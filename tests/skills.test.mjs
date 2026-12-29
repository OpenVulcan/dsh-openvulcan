import { ManagedSkills, target } from 'vulcanskills/core'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { apply } from '../packages/openvulcan/src/skills.js'
import { inlineBytes, skillResults } from '../packages/skills/results.mjs'
import { manage, resolveSource, runtimeDownloads } from '../packages/skills/management.mjs'
import { installResponse, progressType, readSkillResponse } from '../packages/skills/progress.ts'
import { executeNative } from '../packages/skills/native-execution.mjs'

const { create } = createRequire(new URL('../packages/openvulcan/package.json', import.meta.url))('tar')

async function temporary(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'ov-skill-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return home
}
const session = id => ({ agent: { session: { header: { id } } }, signal: AbortSignal.timeout(5000), callId: 'test' })

test('VulcanSkills preserves small values and fails closed when a spill cannot be saved', async () => {
  const results = skillResults({ get: () => undefined })
  const object = { ok: true }
  assert.equal(await results.retain(object, session('a'), 'example'), object)
  const text = 'a'.repeat(inlineBytes)
  assert.equal(await results.retain(text, session('a'), 'example'), text)
  await assert.rejects(results.retain(text + '!', session('a'), 'example'))
})

test('paged skill reads preserve UTF-8 and reject other sessions, changed files and unissued offsets', async t => {
  const file = path.join(await temporary(t), 'spill')
  const results = skillResults({ get: () => ({
    async saveText(input) {
      assert.equal(input.owner.sessionId, 'a')
      await writeFile(file, input.content)
      return { locator: file, retrievalHint: 'read' }
    },
  }) })
  const text = '中🚀'.repeat(inlineBytes)
  const { resultId, bytes, head, tail, truncated } = await results.retain(text, session('a'), 'example')
  assert(truncated && text.startsWith(head) && text.endsWith(tail))
  assert.equal(bytes, Buffer.byteLength(text))
  const read = (id, offset) => results.tool.execute({ resultId, offset }, session(id))
  await assert.rejects(read('b', 0))
  await assert.rejects(read('a', 1))
  await assert.rejects(results.tool.execute({ resultId: file }, session('a')))
  let recovered = '', offset = 0
  while (offset !== null) {
    const page = await read('a', offset)
    recovered += page.text
    assert(page.nextOffset === null || page.nextOffset > offset)
    offset = page.nextOffset
  }
  assert.equal(recovered, text)
  await writeFile(file, Buffer.alloc(bytes, 97))
  await assert.rejects(read('a', 0))
})

function managementHost(t) {
  let fetch
  const ctx = {
    effect(setup) { t.after(setup()) },
    inject(_deps, setup) { setup(this) },
    connection: { fetch: { register(route) { fetch = route.fetch; return () => {} } } },
    settings: { writable: true, configure: () => () => {} },
  }
  const submit = (body, tag = '1', accept = 'application/json') => fetch(new Request('http://localhost', {
    method: 'POST', headers: { 'x-openvulcan': tag, accept }, body: JSON.stringify(body),
  }))
  return { ctx, submit }
}

test('skills follow the active DSH registry and announce failover on the streamed install', async t => {
  const { ctx, submit } = managementHost(t)
  const manager = { registries: async () => ({ registry:'https://registry.npmmirror.com', resolved:'https://registry.npmjs.org/' }) }
  ctx.get = () => manager
  const store = new ManagedSkills([], await temporary(t))
  manage(ctx, store, async () => [])
  const requests = []
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url.hostname)
    return new Response(null, { status: url.hostname === 'registry.npmmirror.com' ? 503 : 404 })
  })
  const events = []
  const install = async () => readSkillResponse(await submit({ action:'installOfficial', id:'openvulcan.codekit' }, '1', progressType),
    event => events.push(event))
  const result = await install()
  assert.deepEqual(requests, ['registry.npmmirror.com','registry.npmjs.org'])
  assert.deepEqual(events.filter(e => e.phase === 'switch'), [{ phase:'switch', resource:'skills', from:'mirror', to:'npm' }])
  assert.equal(result.missingMirror, false)
  assert.equal((await store.state()).downloads, undefined)
  const settings = { preset:'host', automatic:false, overrides:{ node:'npm' } }
  assert.deepEqual((await (await submit({ action:'sources', settings })).json()).settings, settings)
  assert.equal((await submit({ action:'sources', settings:{ ...settings, overrides:{ uv:'https://invalid.example' } } })).status, 409)
  const saved = await store.state()
  assert.deepEqual(saved.downloads, settings)
  const plan = await runtimeDownloads(ctx, saved)
  assert.equal(plan.preferred('node'), 'npm')
  assert.equal(plan.preferred('python'), 'mirror')
  requests.length = events.length = 0
  await install()
  assert.deepEqual(requests, ['registry.npmmirror.com'])
  assert.ok(!events.some(e => e.phase === 'switch'))
})

test('dependency preparation uses the configured runtime sources and streams their changes', async t => {
  const { ctx, submit } = managementHost(t)
  const store = new ManagedSkills([], await temporary(t))
  await store.install(path.resolve('tests/fixtures/echo'))
  const prepared = []
  manage(ctx, store, async () => [], undefined, { environments: {
    async resolve(pkg, language, registry, signal, plan) {
      await plan.run(language, signal, key => {
        prepared.push([language, key])
        if (key === 'mirror') throw Object.assign(new Error(), { code:'network_unavailable' })
      })
    },
  } })
  await submit({ action:'sources', settings:{ preset:'mirror', automatic:true, overrides:{ python:'npm' } } })
  const events = []
  const result = await readSkillResponse(await submit({ action:'prepare', id:'openvulcan.echo' }, '1', progressType),
    event => events.push(event))
  assert.equal(result.error, undefined)
  assert.deepEqual(prepared.sort(), [['node','mirror'],['node','npm'],['python','npm']])
  assert.deepEqual(events.filter(e => e.phase === 'switch'), [{ phase:'switch', resource:'node', from:'mirror', to:'npm' }])
  assert.equal(events.at(-1).phase, 'refresh')
})

test('prepare skips host languages without disturbing managed runtime downloads', async t => {
  const { ctx, submit } = managementHost(t)
  const runtimes = { python: { dependencies: 'host', host: 'dsh' }, node: { dependencies: 'locked' } }
  const record = { id: 'test.mixed', enabled: true, source: { kind: 'local' } }
  const store = {
    state: async () => ({ skills: { [record.id]: record } }),
    find: (state, id) => state.skills[id],
    open: async () => ({ manifest: { runtimes } }),
    forRegistry: () => store,
    official: async () => [],
  }
  const prepared = []
  manage(ctx, store, async () => [], undefined, { environments: {
    async resolve(pkg, language) {
      assert.notEqual(pkg.manifest.runtimes[language].dependencies, 'host')
      prepared.push(language)
    },
  } })
  const prepare = () => submit({ action: 'prepare', id: record.id })
  assert.equal((await prepare()).status, 200)
  assert.deepEqual(prepared, ['node'])
  runtimes.node = { dependencies: 'host', host: 'dsh' }
  assert.equal((await prepare()).status, 409)
  runtimes.python = { dependencies: 'none' }
  assert.equal((await prepare()).status, 200)
  assert.deepEqual(prepared, ['node', 'python'])
})

test('official installs and pinned updates stream real bytes before the archive finishes', { timeout: 5000 }, async t => {
  const { ctx, submit } = managementHost(t)
  const store = new ManagedSkills([], await temporary(t))
  manage(ctx, store, async () => [])
  const id = 'openvulcan.codekit'
  const name = 'vulcanskills-codekit'
  const version = '0.1.0'
  const tarball = 'https://registry.npmjs.org/' + name + '/-/vulcanskills-codekit-' + version + '.tgz'
  let stream, headers
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.href !== tarball) return Response.json({
      name, version, dist: { tarball, integrity: 'sha512-' + Buffer.alloc(64).toString('base64') },
      vulcanSkills: { id, format: 'openvulcan.native', manifestVersion: '0.1.0', protocol: 1, driver: 'codekit-v1',
        engines: { vulcanSkills: '>=0.1.0' }, requires: [], platforms: [target] },
    })
    return new Response(new ReadableStream({ start(controller) {
      stream = controller
      controller.enqueue(Uint8Array.of(1, 2, 3))
    } }), { headers })
  })
  for (const totalBytes of [6, null]) {
    headers = totalBytes ? { 'Content-Length': String(totalBytes) } : {}
    const response = await submit({ action: 'installOfficial', id, version: totalBytes ? undefined : version }, '1', progressType)
    const partial = Promise.withResolvers()
    const events = []
    const result = readSkillResponse(response, event => {
      events.push(event)
      if (event.receivedBytes === 3) partial.resolve(event)
    })
    assert.deepEqual(await Promise.race([partial.promise, result]), { phase: 'download', receivedBytes: 3, totalBytes })
    stream.enqueue(Uint8Array.of(4, 5, 6))
    stream.close()
    assert.match((await result).error, /SHA-512/)
    assert.deepEqual(events.filter(event => event.phase !== 'download').map(event => event.phase), ['resolve', 'verify'])
    assert(events.some(event => event.receivedBytes === 6 && event.totalBytes === totalBytes))
    assert.deepEqual((await store.state()).skills, {})
  }
})

test('local installs keep progress active until the refreshed catalog arrives', async t => {
  const { ctx, submit } = managementHost(t)
  const store = new ManagedSkills([], await temporary(t))
  manage(ctx, store, async () => Object.values((await store.state()).skills))
  const source = path.join(import.meta.dirname, 'fixtures/echo')
  const response = await submit({ action: 'install', source }, '1', progressType)
  const phases = []
  const result = await readSkillResponse(response, event => phases.push(event.phase))
  assert.deepEqual(phases, ['resolve', 'copy', 'validate', 'publish', 'refresh'])
  assert(result.skills.some(skill => skill.enabled))
  const legacy = await submit({ action: 'install', source })
  assert.deepEqual((await legacy.json()).skills.map(skill => skill.version), result.skills.map(skill => skill.version))
})

test('streamed registry failures preserve the mirror hint only for a missing mirror version', async t => {
  const { ctx, submit } = managementHost(t)
  manage(ctx, new ManagedSkills([], await temporary(t)), async () => [])
  const request = { action: 'installOfficial', id: 'openvulcan.codekit' }
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }))
  for (const registry of ['mirror', 'npm']) {
    const response = await submit({ ...request, registry }, '1', progressType)
    const failure = await readSkillResponse(response, () => {})
    assert.match(failure.error, /404/)
    assert.equal(failure.missingMirror, registry === 'mirror')
  }
})

test('progress reader decodes split UTF-8, rejects missing results and cancels unfinished installs', async () => {
  const headers = { 'Content-Type': progressType }
  const bytes = Buffer.from('{"progress":{"phase":"refresh"}}\n{"error":"错误"}\n')
  const split = bytes.indexOf('错') + 1
  const response = new Response(new ReadableStream({ start(controller) {
    controller.enqueue(bytes.subarray(0, split))
    controller.enqueue(bytes.subarray(split))
    controller.close()
  } }), { headers })
  assert.equal((await readSkillResponse(response, event => assert.equal(event.phase, 'refresh'))).error, '错误')
  await assert.rejects(readSkillResponse(new Response('{"progress":{"phase":"publish"}}\n', { headers }), () => {}))
  let signal
  const pending = installResponse(new AbortController().signal, async current => {
    signal = current
    await new Promise(resolve => current.addEventListener('abort', resolve, { once: true }))
  }, assert.fail)
  await pending.body.cancel()
  assert(signal.aborted)
})

test('OpenVulcan avoids duplicate tools and identifies the mounted standalone runner', async t => {
  for (const standalone of ['vulcanskills', '@openvulcan/vulcanskills', '@openvulcan/vulcan-skills']) {
    const { ctx, submit } = managementHost(t)
    ctx.profileContext = { startedBundles: ['dsh-openvulcan', standalone] }
    ctx.tools = { register: () => assert.fail('Only the standalone runner should register tools.') }
    apply(ctx)
    const status = await (await submit({ action: 'list' })).json()
    assert.equal(status.standalone, standalone)
    assert.equal(status.writable, false)
    assert.equal(status.legacy, true)
    assert.equal((await submit({ action: 'installOfficial', id: 'openvulcan.codekit' })).status, 403)
  }
})

test('skill manager validates trusted sources and guide requirements for individual and package modes', async t => {
  const home = await temporary(t)
  const store = new ManagedSkills([], path.join(home, 'skills'))
  await mkdir(store.home)
  const { ctx, submit } = managementHost(t)
  manage(ctx, store, async () => Object.values((await store.state()).skills))
  const source = path.join(home, 'package')
  await mkdir(source)
  const echo = path.join(import.meta.dirname, 'fixtures/echo')
  const manifest = JSON.parse(await readFile(path.join(echo, 'vulcan-skill.json'), 'utf8'))
  const id = manifest.id
  manifest.tools = manifest.tools.filter(tool => tool.runtime === 'node')
  delete manifest.runtimes.python
  manifest.version += '-without-guide'
  delete manifest.guide
  const write = async (file, data) => {
    await mkdir(path.dirname(path.join(source, file)), { recursive: true })
    await writeFile(path.join(source, file), data)
  }
  await write('vulcan-skill.json', JSON.stringify(manifest))
  for (const tool of manifest.tools) {
    for (const file of [tool.entry, tool.inputSchema]) await write(file, await readFile(path.join(echo, file)))
  }
  const archive = path.join(home, 'skill.tgz')
  await create({ gzip: true, file: archive, cwd: home }, ['package'])
  const install = { action: 'install', source: archive }
  assert.equal((await submit(install, '0')).status, 403)
  ctx.settings.writable = false
  assert.equal((await submit(install)).status, 403)
  ctx.settings.writable = true
  assert.equal((await submit({ ...install, source: '.' })).status, 409)
  assert.equal((await submit({ ...install, source: 'npm:example@latest' })).status, 409)
  assert.equal((await submit(install)).status, 200)
  assert.equal((await submit({ action: 'guideMode', id, mode: 'always' })).status, 409)
  for (const action of ['mode', 'packageMode']) {
    assert.equal((await submit({ action, id, tool: 'node_echo', mode: 'implicit' })).status, 409)
    assert.deepEqual((await store.state()).skills[id].modes, {})
  }
  assert.equal((await submit({ action: 'uninstall', id })).status, 200)
  assert.deepEqual((await store.state()).skills, {})
  const add = { action: 'install', source: echo }
  assert.equal((await submit(add)).status, 200)
  const guide = mode => submit({ action: 'guideMode', id, mode })
  assert.equal((await guide('implicit')).status, 409)
  assert.equal((await guide('always')).status, 200)
  assert.equal((await submit(add)).status, 200)
  assert.equal((await store.state()).skills[id].guideMode, 'always')
  assert.equal((await guide('default')).status, 200)
  assert(!Object.hasOwn((await store.state()).skills[id], 'guideMode'))
})

test('process-v1 uses the confined executable and passes a single action envelope', async () => {
  const exec = session('native')
  const pkg = { driver: 'process-v1', root: '/fixture', executable: '/fixture/skill' }
  const args = { message: 'hello' }
  let input, released = false
  const ctx = {
    workingDirectory: { ensure: () => '/workspace' },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    sandbox: { confine: async argv => ({ argv: ['sandbox', ...argv] }) },
    subprocess: {
      spawn({ argv, cwd, env }) {
        assert.deepEqual(argv, ['sandbox', pkg.executable])
        assert.equal(cwd, '/workspace')
        assert.equal(env.PATH, undefined)
        return {
          stdin: { on() {}, end: data => { input = JSON.parse(data) } },
          done: Promise.resolve({ exitCode: 0 }),
          collected: { stdout: { readFrom: () => ({ text: JSON.stringify({ value: input.args }) }) } },
          terminate() {}, waitForExit() { released = true },
        }
      },
    },
  }
  assert.deepEqual(await executeNative(ctx, exec, pkg, 'echo', args), args)
  assert.deepEqual(input, { action: 'echo', args })
  assert(released)
})

test('registry choice follows DSH without accepting arbitrary client endpoints', async () => {
  const host = (registry, resolved) => ({ get: () => ({ registries: async () => ({ registry, resolved }) }) })
  const manager = host('https://registry.npmmirror.com/', 'https://registry.npmjs.org/')
  assert.equal(await resolveSource(manager, 'host'), 'mirror')
  assert.equal(await resolveSource(manager, 'npm'), 'npm')
  assert.equal(await resolveSource(host(null, 'https://registry.npmjs.org/'), 'host'), 'npm')
  await assert.rejects(resolveSource(manager, 'https://example.org/'))
  await assert.rejects(resolveSource(host('https://example.org/'), 'host'))
})
