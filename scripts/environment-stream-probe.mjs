// Run against the local matrix packages. Only synthetic secrets are used.
// 仅在隔离的矩阵宿主里使用合成凭据。
import assert from 'node:assert/strict'
import { readFileSync, unlinkSync } from 'node:fs'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { versions } from './versions.mjs'
import { installEnvironment } from '../packages/environment/host.ts'
import { guardStreams } from '../packages/environment/streams.ts'
import { compileSecrets } from '../packages/environment/redaction.ts'

const requireDSH = createRequire(resolve('.matrix', versions[0], 'package.json'))
const dsh = name => import(pathToFileURL(requireDSH.resolve('@deepseek-ai/' + name)).href)
const { Context } = await dsh('cordis')
const ctx = new Context()
const output = await dsh('dsh-subprocess-local/output')
const session = 'scope-fixture'
const variable = 'SYNTHETIC_STREAM_KEY'
const head = 'fixture-probe-'
const tail = 'private-38-END'
const marker = head + tail
let injectionEnabled = true
const events = []
const agent = { id: session, ctx, session: { header: { id: session }, append: (_, data) => events.push(data) } }
const otherSession = 'scope-secondary'
const other = { ...agent, id: otherSession, session: { ...agent.session, header: { id: otherSession } } }
const files = new Set()
const check = data => {
  const text = JSON.stringify(data)
  for (const part of [head, tail]) assert(!text.includes(part), 'Plaintext fragment reached a consumer')
}
const signal = () => AbortSignal.timeout(20000)

function benchmark() {
  const samples = Array.from({ length: 32 }, (_, i) => 'synthetic-token-' + String(i).padStart(2, '0') + '-long-suffix')
  const filter = compileSecrets(samples)()
  const buf = Buffer.alloc(4096, 0x78)
  buf.write(samples[11], 120)
  const expected = buf.toString().replace(samples[11], '[redacted]')
  for (let i = 0; i < 500; i++) assert.equal(filter.push(buf).toString(), expected)
  const times = []
  for (let i = 0; i < 5000; i++) {
    const start = performance.now()
    const text = filter.push(buf)
    times.push(performance.now() - start)
    assert.equal(text.toString(), expected)
  }
  times.sort((a, b) => a - b)
  const ms = p => Number(times[Math.floor(times.length * p)].toFixed(4))
  console.log('Synthetic per-chunk matching time (ms), excluding compilation and I/O', {
    bytes: buf.length, count: times.length, secrets: samples.length, p50: ms(.5), p95: ms(.95), p99: ms(.99),
  })
}

async function launch() {
  ctx.provide('systemPrompt', { section() {}, tools() {}, getSectionOrder() { return 1 } })
  ctx.provide('agents', { get: id => id === session ? agent : id === otherSession ? other : undefined })
  ctx.provide('workspaceRegistry', { resolveBySession: () => ({ id: 'w1' }) })
  ctx.provide('workingDirectory', { ensure: async () => process.cwd() })
  ctx.provide('credentials', { async readRecord() {
    return { kind: 'grant', payload: { version: 1, revision: 'fixture-' + injectionEnabled, rows: [
      { name: variable, scope: 'session', target: session, description: '', secret: true, value: marker, inject: injectionEnabled },
      { name: 'SYNTHETIC_UNCHECKED', scope: 'global', target: '', description: '', secret: true, value: 'never-injected' },
      { name: 'SYNTHETIC_PUBLIC', scope: 'global', target: '', description: '', secret: false, value: 'example', inject: true },
      { name: 'SCOPE_LABEL', scope: 'session', target: session, description: '', secret: true, value: 'sample-alpha' },
      { name: 'SCOPE_LABEL', scope: 'session', target: otherSession, description: '', secret: true, value: 'sample-beta' },
    ] } }
  } })
  await ctx.plugin((await dsh('dsh-subprocess-local')).default)
  await ctx.plugin((await dsh('dsh-pwsh-local')).default, { maxOutputBytes: 128 })
  await ctx.plugin(await dsh('dsh-shell-env'))
  await ctx.plugin((await dsh('dsh-tools')).default)
  await ctx.plugin(await dsh('dsh-tool-registry-native'))
  await ctx.plugin((await dsh('dsh-jobs-local')).default, { pumpPollMs: 15 })
  ctx.jobs.attachController('fixture')
  const pwsh = await dsh('dsh-tool-pwsh')
  pwsh.apply({ tools: ctx.tools, shell: ctx.shell, shellEnv: ctx.shellEnv, workingDirectory: ctx.workingDirectory,
    systemPrompt: ctx.systemPrompt, get: key => ctx.get(key), inject: (_, cb) => cb(ctx) }, {})
  const before = Object.getOwnPropertyDescriptor(ctx.subprocess, 'spawn')
  const plugin = ctx.plugin({ name: 'stream-probe', apply(scope) {
    installEnvironment(scope, async () => output)
  } })
  await plugin
  await sleep(80)
  assert.notDeepEqual(Object.getOwnPropertyDescriptor(ctx.subprocess, 'spawn'), before)
  return async () => {
    await plugin.dispose()
    assert.deepEqual(Object.getOwnPropertyDescriptor(ctx.subprocess, 'spawn'), before)
  }
}
let counter = 0
async function call(command, background, owner = agent) {
  const args = { command, description: 'Synthetic test', run_in_background: background }
  const result = (await ctx.tools.execute({ agent: owner, calls: [{
    id: 'probe-' + ++counter, type: 'tool_call', name: 'pwsh', arguments: JSON.stringify(args),
  }], signal: signal() })).results[0].result
  assert(!result.isError, result.error?.message)
  check(result)
  return result.value
}
async function concurrent() {
  // These labels are public fixtures marked secret in opposite sessions.
  // 相同的测试文本在两个会话分别登记不同部分，检查并发时的作用域。
  const script = '[Console]::Write("sample-alpha|sample-beta|" + $env:SYNTHETIC_PUBLIC + "|" + ' +
    '[bool]$env:SYNTHETIC_STREAM_KEY + "|" + [bool]$env:SYNTHETIC_UNCHECKED)'
  const [left, right] = await Promise.all([call(script, false), call(script, false, other)])
  assert.equal(left.stdout.text, '[redacted]|sample-beta|example|True|False')
  assert.equal(right.stdout.text, 'sample-alpha|[redacted]|example|False|False')
  console.log('Concurrent DSH sessions applied independent rules')
}
async function jobs() {
  const exec = '$s=$env:SYNTHETIC_STREAM_KEY; '
  const fg = await call(exec + '[Console]::Write($s); [Console]::Error.Write($s); exit 4', false)
  assert.equal(fg.stdout.text, '[redacted]')
  assert.equal(fg.stderr.text, '[redacted]')
  const script = exec + '[Console]::Write(("_"*320)+"READY|"+$s.Substring(0,14)); ' +
    '[Console]::Error.Write(("+"*320)+"READY|"+$s.Substring(0,14)); Start-Sleep -Milliseconds 1200; ' +
    '[Console]::Write($s.Substring(14)+"|DONE"); [Console]::Error.Write($s.Substring(14)+"|DONE"); ' +
    'Start-Sleep -Milliseconds 700'
  const start = performance.now()
  const { jobId } = await call(script, true)
  assert(jobId)
  let first, second, collected = ''
  let partialFiles = 0
  for (;;) {
    const current = ctx.jobs.read(jobId, session)
    check(current)
    collected += current.chunks.map(c => c.text).join('')
    check(collected)
    const now = performance.now() - start
    for (const path of current.job.output.spillPaths ?? []) {
      files.add(path)
      const text = readFileSync(path, 'utf8')
      check(text)
      if (text.endsWith('READY|') && current.job.status === 'running') partialFiles++
    }
    if (!first && collected.includes('READY|')) {
      assert(!collected.includes('DONE') && current.job.status === 'running')
      first = now
    }
    if (!second && collected.includes('[redacted]|DONE')) {
      assert.equal(current.job.status, 'running')
      second = now
    }
    if (current.job.status === 'completed') break
    assert(now < 16000 && current.job.status === 'running')
    await sleep(10)
  }
  assert(first && second && second - first > 700)
  assert(partialFiles && files.size === 2)
  for (const path of files) {
    const text = readFileSync(path, 'utf8')
    check(text)
    assert(text.endsWith('READY|[redacted]|DONE'))
  }
  assert.equal(collected.match(/\[redacted\]/g)?.length, 2)
  check(events)
  console.log('Live DSH foreground, jobs, stdout and stderr spill checks passed', {
    firstMs: Math.round(first), maskedMs: Math.round(second), exitMs: Math.round(performance.now() - start),
    partialFileChecks: partialFiles, files: files.size,
  })
}
async function cancel() {
  const command = '[Console]::Write(("_"*320)+"READY|"+$env:SYNTHETIC_STREAM_KEY.Substring(0,14)); ' +
    'Start-Sleep -Seconds 10'
  const { jobId } = await call(command, true)
  const start = performance.now()
  let requested = false, spill
  for (;;) {
    const current = ctx.jobs.read(jobId, session)
    check(current)
    if (current.job.output.spillPaths?.length) {
      spill = current.job.output.spillPaths[0]
      files.add(spill)
      const text = readFileSync(spill, 'utf8')
      check(text)
      if (!requested && text.endsWith('READY|')) {
        assert.equal(ctx.jobs.kill(jobId, session, 'Fixture cancelled'), 'requested')
        requested = true
      }
    }
    if (current.job.status !== 'running') break
    assert(performance.now() - start < 9000)
    await sleep(15)
  }
  assert(requested && spill)
  const final = readFileSync(spill, 'utf8')
  check(final)
  assert(final.endsWith('READY|[redacted]'))
  check(events)
  console.log('DSH job cancellation masked the incomplete prefix')
}

async function toolTerminal() {
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: 'danger-full-access' }) })
  await ctx.plugin((await dsh('dsh-terminal')).default)
  await ctx.plugin(await dsh('dsh-terminal-bash'), { shellDialect: 'pwsh', backendType: 'shell' })
  await ctx.plugin(await dsh('dsh-tool-terminal'))
  async function tool(name, args) {
    const result = (await ctx.tools.execute({ agent, calls: [{
      id: 'test-' + name + ++counter, type: 'tool_call', name, arguments: JSON.stringify(args),
    }], signal: signal() })).results[0].result
    assert(!result.isError, result.error?.message)
    check(result)
    return result.value
  }
  const { sessionId } = await tool('terminal_open', { type: 'shell' })
  try {
    const text = '[Console]::WriteLine($env:SYNTHETIC_STREAM_KEY)'
    const reply = await tool('terminal_send', { sessionId, text })
    assert(reply.viewport.includes('[redacted]'))
    console.log('DSH terminal_open and terminal_send tool results masked')
    injectionEnabled = false
    const after = await call('[Console]::Write([bool]$env:SYNTHETIC_STREAM_KEY)', false)
    assert.equal(after.stdout.text, 'False')
    const inspect = '[Console]::WriteLine("present=" + [bool]$env:SYNTHETIC_STREAM_KEY)'
    const live = await tool('terminal_send', { sessionId, text: inspect })
    assert(live.viewport.includes('present=True'))
    const fresh = await tool('terminal_open', { type: 'shell' })
    try {
      const updated = await tool('terminal_send', { sessionId: fresh.sessionId, text: inspect })
      assert(updated.viewport.includes('present=False'))
      console.log('Revocation affected new commands and new terminals only')
    } finally {
      await tool('terminal_close', { sessionId: fresh.sessionId })
    }
  } finally {
    await tool('terminal_close', { sessionId })
  }
}

async function terminal() {
  const guard = guardStreams(ctx.subprocess, output)
  const handle = await guard.run(session, [marker], () => ctx.subprocess.spawnTerminal({
    argv: [ctx.shell.program.executable, '-NoProfile', '-NonInteractive', '-Command',
      '[Console]::Write("START|" + $env:SYNTHETIC_STREAM_KEY.Substring(0,14)); Start-Sleep -Milliseconds 550; ' +
      '[Console]::WriteLine($env:SYNTHETIC_STREAM_KEY.Substring(14) + "|DONE")'],
    cwd: process.cwd(), rows: 30, cols: 120, terminalType: 'dumb', graceMs: 1000,
    env: { DSH_SHELL: '1', DSH_SESSION_ID: session, DSH_PTY_SESSION_ID: 'test' },
    signal: signal(),
  }), { [variable]: marker })
  const timer = setTimeout(() => void handle.terminate(), 12000)
  try {
    let text = ''
    for await (const chunk of handle.output) {
      text += chunk.toString()
      check(text)
    }
    assert.equal((await handle.done).exitCode, 0)
    assert(text.includes('START|[redacted]|DONE'))
    console.log('Local PTY split output masked')
  } finally {
    clearTimeout(timer)
    await handle.terminate()
    guard.close()
  }
}
try {
  assert.equal(process.env[variable], undefined)
  if (process.argv.includes('--bench')) benchmark()
  const unload = await launch()
  await concurrent()
  await jobs()
  await cancel()
  await toolTerminal()
  injectionEnabled = true
  await unload()
  const after = await call('[Console]::Write([bool]$env:SYNTHETIC_STREAM_KEY)', false)
  assert.equal(after.stdout.text, 'False')
  await terminal()
  assert.equal(process.env[variable], undefined)
} finally {
  await ctx.fiber.dispose()
  for (const path of files) unlinkSync(path)
}
if (process.platform === 'win32') process.exit(process.exitCode ?? 0)
