import { ManagedSkills } from '@openvulcan/vulcanskills/core'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { apply } from '../packages/openvulcan/src/skills.js'
import { inlineBytes, skillResults } from '../packages/skills/results.mjs'
import { manage, resolveSource } from '../packages/skills/management.mjs'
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
  const submit = (body, tag = '1') => fetch(new Request('http://localhost', {
    method: 'POST', headers: { 'x-openvulcan': tag }, body: JSON.stringify(body),
  }))
  return { ctx, submit }
}

test('OpenVulcan avoids duplicate tools and identifies the mounted standalone runner', async t => {
  for (const standalone of ['@openvulcan/vulcanskills', '@openvulcan/vulcan-skills']) {
    const { ctx, submit } = managementHost(t)
    ctx.profileContext = { startedBundles: ['@openvulcan/dsh-openvulcan', standalone] }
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
