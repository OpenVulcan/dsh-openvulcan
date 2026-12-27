// Isolated host experiments. This file is not part of the plugin or a model tool.
// 仅用合成变量验证宿主边界，不随插件发布，也不向模型注册命令。
import assert from 'node:assert/strict'
import { readFileSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { versions } from './versions.mjs'
import { installEnvironment } from '../packages/environment/host.ts'

const requireDSH = createRequire(resolve('.matrix', versions[0], 'package.json'))
const dsh = name => import(pathToFileURL(requireDSH.resolve('@deepseek-ai/' + name)).href)
const { Context } = await dsh('cordis')
const { default: Subprocess } = await dsh('dsh-subprocess-local')
const { default: Pwsh } = await dsh('dsh-pwsh-local')
const { BashTerminalBackend } = await dsh('dsh-terminal-bash')
const env = await dsh('dsh-shell-env')
const pwsh = await dsh('dsh-tool-pwsh')
const ctx = new Context()
const key = 'DSH_OV_PROBE_REGION'
const plain = 'OV_PROBE_REGION'
const secret = 'OV_PRIVATE_FIXTURE'
const marker = 'fake-only-38./@secret'
const cwd = process.cwd()
const scope = id => ({ agent: { ctx, session: { header: { id } } }, signal: AbortSignal.timeout(15000) })

async function aliases() {
  let tool
  let variableTool
  let record
  pwsh.apply({
    shell: ctx.shell, shellEnv: ctx.shellEnv, tools: { register(t) { tool = t } },
    systemPrompt: { section() {}, getSectionOrder() { return 1 } }, workingDirectory: { ensure: async () => cwd },
  }, { enableRunInBackground: false })
  assert.throws(() => ctx.shellEnv.register({ name: 'plain', variables: { [plain]: { description: 'probe' } } }), /invalid key/)
  assert.throws(() => ctx.shellEnv.register({ name: 'reserved', variables: { DSH_SESSION_ID: { description: 'probe' } } }), /reserved key/)
  const plugin = ctx.plugin({ name: 'probe', inject: ['shellEnv'], apply(scope) {
    installEnvironment({
      credentials: {
        readRecord: async () => record,
        async modifyRecord(_, update) { return record = await update(record) },
      },
      workspaceRegistry: { resolveBySession: () => ({ id: 'workspace' }) },
      logger: scope.logger, effect: fn => scope.effect(fn), on: (...args) => scope.on(...args), get: () => undefined,
      inject([name], cb) {
        if (name === 'shellEnv') cb(scope)
        if (name === 'tools') cb({ tools: { register(t) { variableTool = t } } })
      },
    })
  } })
  await plugin
  const run = id => tool.execute({
    description: 'Fixture',
    command: '[Console]::Write("$($env:DSH_SESSION_ID)|$($env:DSH_OV_PROBE_REGION)|$($env:OV_PROBE_REGION)")',
  }, scope(id))
  try {
    const ids = ['A', 'B', 'C', 'D']
    await Promise.all(ids.map(id => variableTool.execute({ action: 'set_session', name: 'probe_region', value: id }, scope(id))))
    const results = await Promise.all(ids.map(run))
    for (const [i, result] of results.entries()) assert.equal(result.stdout.text, ids[i] + '|' + ids[i] + '|')
    const direct = await Promise.all(ids.map(async id => {
      const spec = ctx.shell.resolve({ command: '[Console]::Write($env:OV_PROBE_REGION)', env: { [plain]: id } })
      return (await ctx.shell.execute(spec)).result()
    }))
    assert.deepEqual(direct.map(r => r.stdout.text), ids)
    await variableTool.execute({ action: 'set_session', name: 'probe_region' }, scope('A'))
    assert.equal((await run('A')).stdout.text, 'A||')
    console.log('Native pwsh: 4 isolated sessions, public aliases, removal, reserved names, explicit per-call env passed')
  } finally { await plugin.dispose() }
  assert.equal((await run('B')).stdout.text, 'B||')
}

function redact(text, value) {
  return text.replaceAll(value, '[masked]').replaceAll(encodeURIComponent(value), '[masked]')
}

async function postExecute() {
  // Exercise the real policy pipeline. Only the synthetic fixture provides a secret to the executor.
  // 用宿主的工具管线验证脱敏时机，仅此隔离用例向执行器提供合成密钥。
  ctx.provide('systemPrompt', { section() {}, tools() {}, getSectionOrder() { return 1 } })
  await ctx.plugin((await dsh('dsh-tools')).default)
  await ctx.plugin(await dsh('dsh-tool-registry-native'))
  pwsh.apply({
    tools: ctx.tools, systemPrompt: ctx.systemPrompt, shellEnv: ctx.shellEnv,
    shell: {
      resolve: request => ctx.shell.resolve({ ...request, env: { [secret]: marker } }),
      execute: spec => ctx.shell.execute(spec),
    },
  }, { enableRunInBackground: false })
  let matched = false
  let observed
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next()
    if (decision.kind !== 'accept' || result.isError || exec.name !== 'pwsh') return decision
    const value = result.value
    matched = value.stdout.text.includes(marker) && value.stderr.text.includes(marker)
    const mask = stream => ({ ...stream, text: redact(stream.text, marker) })
    return { ...decision, value: { ...value, stdout: mask(value.stdout), stderr: mask(value.stderr) } }
  })
  ctx.on('tools/result', (_, result) => { observed = result })
  const command = '[Console]::Write($env:OV_PRIVATE_FIXTURE); [Console]::Error.Write($env:OV_PRIVATE_FIXTURE); exit 2'
  const batch = await ctx.tools.execute({ calls: [{ type: 'tool_call', id: 'fixture', name: 'pwsh',
    arguments: JSON.stringify({ description: 'fixture', command }) }], signal: AbortSignal.timeout(15000) })
  const result = batch.results[0].result
  assert(!result.isError, result.error?.message)
  assert(matched && observed)
  assert.equal(result.value.stdout.text, '[masked]')
  assert.equal(result.value.stderr.text, '[masked]')
  assert(!JSON.stringify([batch, observed]).includes(marker))
  assert(JSON.stringify(result.content).includes('[masked]'))
  console.log('DSH tools/post-execute: structured values, model content and tools/result masked')
}

async function outputs() {
  // The foreground renderer is downstream of both the job reader and file spooling.
  // 原生命令的任务读取和超长输出落盘都发生在最终结果渲染前。
  const spec = ctx.shell.resolve({
    command: '[Console]::Write($env:OV_PRIVATE_FIXTURE + ("_" * 250) + $env:OV_PRIVATE_FIXTURE)',
    env: { [secret]: marker }, stdoutMaxBytes: 64,
  })
  const execution = await ctx.shell.execute(spec)
  const result = await execution.result()
  const raw = execution.observed.stdout.readFrom(0)
  assert(raw.spillPath)
  try {
    assert(raw.lossy && raw.text.includes(marker))
    assert(readFileSync(raw.spillPath, 'utf8').includes(marker))
    assert(!redact(result.stdout.text, marker).includes(marker))
    console.log('Confirmed: final filtering alone misses the original job reader and spill file')
  } finally { unlinkSync(raw.spillPath) }

  for (const maxBytes of [4096, 12]) {
    const command = '$s=$env:OV_PRIVATE_FIXTURE; [Console]::Write($s.Substring(0,5)); Start-Sleep -Milliseconds 50; ' +
      '[Console]::Write($s.Substring(5)); [Console]::Error.Write([uri]::EscapeDataString($s)); exit 4'
    const handle = ctx.subprocess.spawn({
      argv: [ctx.shell.program.executable, '-NoProfile', '-NonInteractive', '-Command', command],
      cwd, env: { [secret]: marker }, signal: AbortSignal.timeout(12000), graceMs: 1000,
      stdio: { stdin: 'ignore', stdout: { maxBytes }, stderr: { maxBytes } },
    })
    const outcome = await handle.done
    assert.equal(outcome.exitCode, 4)
    for (const pipe of [handle.collected.stdout, handle.collected.stderr]) {
      const read = pipe.readFrom(0)
      assert.equal(read.spillPath, undefined)
      const visible = read.lossy ? '[withheld]' : redact(read.text, marker)
      assert.equal(visible, maxBytes === 12 ? '[withheld]' : '[masked]')
    }
  }
  console.log('Bounded no-spill prototype: split writes, encoded stderr, failure and truncated output passed')
}

async function terminal() {
  // Capture the actual backend request before allocation, then test the lower-level PTY separately.
  // 先截取内置终端实际提交的启动参数，再单独验证底层 PTY。
  let request
  const stop = new Error('fixture')
  const backend = new BashTerminalBackend({ sandboxPolicy: { resolve: () => ({ mode: 'danger-full-access' }) } },
    { shellPath: ctx.shell.program.executable, shellDialect: 'pwsh', shellArgs: [] },
    async spec => { request = spec; throw stop })
  await assert.rejects(backend.spawn({ cwd, owner: { id: 'A', ctx, session: {} }, sessionId: 'probe' }), e => e === stop)
  assert.equal(request.env.DSH_SESSION_ID, 'A')
  assert(!(key in request.env) && !(plain in request.env))
  const handle = await ctx.subprocess.spawnTerminal({
    argv: [ctx.shell.program.executable, '-NoProfile', '-NonInteractive', '-Command',
      '[Console]::WriteLine("probe=" + $env:OV_PRIVATE_FIXTURE)'],
    cwd, rows: 30, cols: 120, terminalType: 'dumb', graceMs: 1000, env: { [secret]: marker },
    signal: AbortSignal.timeout(12000),
  })
  const timeout = setTimeout(() => void handle.terminate(), 12000)
  try {
    let text = ''
    for await (const chunk of handle.output) text += chunk.toString()
    assert.equal((await handle.done).exitCode, 0)
    assert(text.includes(marker))
    assert(!redact(text, marker).includes(marker))
    console.log('PTY: built-in launch omits the registry; explicit env works, raw output precedes filtering')
  } finally { clearTimeout(timeout); await handle.terminate() }
}

async function mcp() {
  const code = (await build({ entryPoints: [requireDSH.resolve('@deepseek-ai/dsh-mcp-client/src/credentials.ts')],
    write: false, bundle: true, format: 'cjs', platform: 'node', packages: 'external' })).outputFiles[0].text
  const lib = { exports: {} }
  new Function('module', 'exports', 'require', code)(lib, lib.exports, requireDSH)
  const { McpTemplateBinding } = lib.exports
  let current
  const owner = { get(k) {
    assert.equal(k, 'credentials')
    return { resolve: async ref => ref === 'OV_TEST' ? { value: current } : undefined }
  } }
  const ref = '$' + '{credential:OV_TEST}'
  const base = { expandTemplates: true, serverName: 'fixture' }
  const stdio = { ...base, transport: 'stdio', command: 'fake', args: [], cwd, env: { PLAIN: ref } }
  const http = { ...base, transport: 'streamable-http', url: 'https://example.invalid/', headers: { Authorization: 'Bearer ' + ref } }
  const a = new McpTemplateBinding(owner, stdio)
  const b = new McpTemplateBinding(owner, http)
  const signal = AbortSignal.timeout(5000)
  for (current of [marker, marker + ' rotated']) {
    assert.equal((await a.resolve(signal)).env.PLAIN, current)
    assert.equal((await b.resolve(signal)).headers.Authorization, 'Bearer ' + current)
  }
  for (const binding of [a, b]) {
    for (const value of [marker, current, encodeURIComponent(current)]) {
      assert(!binding.diagnostic(new Error('fixture ' + value), 'test').includes(value))
    }
  }
  assert.equal(stdio.env.PLAIN, ref)
  assert.equal(http.headers.Authorization, 'Bearer ' + ref)
  console.log('MCP: stdio, HTTP, rotation, diagnostic redaction and immutable configuration passed')
}

try {
  for (const name of [key, plain, secret]) assert.equal(process.env[name], undefined)
  await ctx.plugin(Subprocess)
  await ctx.plugin(Pwsh)
  await ctx.plugin(env)
  await aliases()
  await outputs()
  await postExecute()
  await mcp()
  await terminal()
  for (const name of [key, plain, secret]) assert.equal(process.env[name], undefined)
} finally { await ctx.fiber.dispose() }
// On Windows the PTY helper can keep a handle after the terminal and Cordis close.
// Windows 上 PTY 的辅助句柄可能在终端和 Cordis 关闭后继续存活。
if (process.platform === 'win32') process.exit(process.exitCode ?? 0)
