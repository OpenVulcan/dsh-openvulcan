import { collectMedia } from './media-accounting.ts'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import dns from 'node:dns/promises'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { add, remove, newProfile, saveNew, rename } from '../packages/accounts/store.ts'
import { studioWorkspace, studioOrigin, studioId } from '../packages/accounts/studio.ts'
import { utilityService, type UtilityTarget } from '../packages/media/utilities.ts'
import { sources } from '../packages/accounts/native.ts'
import { designGranted, designGrants } from '../packages/accounts/open-design.ts'
import { inputEvidence } from '../packages/model-catalog/runtime.ts'
import { section } from '../packages/core/catalog.ts'
import { catalogMedia, mediaProviders } from '../packages/media/catalog.ts'
import { apiKey, applyManifest, localInfo, localRoutes } from '../packages/media/local.ts'
import { example, operations, parseManifest, type Delta, type Rule } from '../packages/media/manifest.ts'
import { seedCatalog } from './seed-catalog.ts'
import { mediaSkills } from '../packages/media/skills.ts'
import { mediaTree } from '../packages/model-manager/media-tree.ts'

const catalog = { info: () => ({ version: '', toolVersion: 1, providers: [] }), provider: () => undefined }
const id = 'custom-api'
const secret = 'fixture-private-key'
const rule = example({ provider: id, account: id, name: 'Custom', label: id, origin: 'https://example.invalid', basePath: '/v1/' })
const doc = (...routes: Rule[]) => ({ version: 1, routes })
const search: Rule = { ...rule, id: 'my-search', action: 'search', path: 'find', body: { query: '$prompt' },
  result: { type: 'json', field: 'data' } }
delete search.options
const noop = () => {}

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'ov-test-media-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const fs = new LocalFileSystem(new Context(), { cwd: tmpdir(), diffBasisMaxBytes: 1024 })
  const store = { ns: section, revision: 1, value: { mediaManifest: '', mediaExcluded: {} as Record<string, boolean> } }
  const profile = { api: 'openai-completions', baseURL: 'https://example.invalid/v1', apiKeyEnv: 'TEST_LOCAL_MEDIA' }
  const env = new Map([[profile.apiKeyEnv, secret]])
  const records = new Map<string, CredentialRecord>()
  const ctx = {
    llm: { listConfigurableProviders: () => [{ provider: id, displayName: 'Example', declared: true, settingsNs: 'pi',
      settingsPath: ['providers', id] }] },
    credentials: {
      listRecords: async () => [...records.keys()].map(key => ({ key })),
      describeRecord: async (key: string) => ({ configured: records.has(key), kind: records.get(key)?.kind }),
      readRecord: async (key: string) => records.get(key),
      modifyRecord: async (key: string, fn: (current?: CredentialRecord) => Promise<CredentialRecord>) => {
        const record = await fn(records.get(key))
        records.set(key, record)
        return record
      },
      deleteRecord: async (key: string) => { records.delete(key) },
      describe: async (ref: string) => ({ configured: env.has(ref) }),
      resolve: async (ref: string) => ({ value: env.get(ref) }),
    },
    settings: {
      describe: () => [store, { ns: 'pi', value: { providers: { [id]: profile } } }],
      async mutate(ns: string, ops: { path: string[]; value?: string }[], revision: number) {
        assert.equal(ns, section)
        assert.equal(revision, store.revision++)
        for (const op of ops) {
          if (op.path[0] === 'mediaManifest') store.value.mediaManifest = op.value ?? ''
          else delete store.value.mediaExcluded[op.path[1]!]
        }
      },
    },
    fs, workingDirectory: { ensure: async () => home }, get: () => undefined,
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: home }) },
  } as unknown as Context
  const exec = { signal: new AbortController().signal, agent: { session: {} } } as ToolRunContext
  const flags = store.value.mediaExcluded
  const control = { mediaExcluded: { get: () => flags }, mediaPreferences: { get: () => ({}) },
    modelAccounts: { get: () => ({}) }, additionalModels: { get: () => ({}) } }
  Object.assign(ctx, { get: (name: string) => name === 'openvulcanControl' ? control : undefined })
  const skills = () => mediaSkills(ctx, catalog, () => flags)
  const config = skills().find(s => s.name === 'media_config')!
  const run = skills().find(s => s.name === 'media_run')!
  async function save(...routes: Rule[]) {
    const revision = store.revision
    const { digest } = await applyManifest(ctx, catalog, doc(...routes), revision)
    await applyManifest(ctx, catalog, doc(...routes), revision, digest, noop)
    return localRoutes(ctx, catalog)
  }
  return { ctx, config, run, flags, skills, exec, home, profile, store, save, env }
}

test('one configured directory indexes accounts once and reads new credentials on the next build', async t => {
  const { ctx, save, env } = await fixture(t)
  await save(rule)
  const records = t.mock.method(ctx.credentials, 'listRecords')
  const seed = seedCatalog()
  const read = async () => {
    const rows = await mediaProviders(ctx, seed, true, 'configured')
    assert.ok(rows.some(row => row.id !== id))
    assert.ok(!JSON.stringify(rows).includes(secret))
    return rows.find(row => row.id === id)!.models.find(model => model.local?.id === rule.id)!
  }
  assert.ok(!(await read()).unavailable)
  assert.equal(records.mock.callCount(), 1)
  env.clear()
  assert.ok((await read()).unavailable)
  assert.equal(records.mock.callCount(), 2)
})

test('local rule parser rejects credentials, unbounded requests, unknown substitutions and unsafe selectors', () => {
  for (const action of operations) assert.doesNotThrow(() => parseManifest(doc(example(undefined, action))))
  for (const patch of [
    { path: 'https://other.invalid' }, { path: '../v1' }, { path: 'images?token=1' }, { path: 'a/%2e%2e' },
    { path: '/api' }, { auth: 'basic' }, { headers: {} }, { origin: 'https://other.invalid' },
    { body: { ...rule.body, api_key: 'bad' } }, { body: { ...rule.body, input: '$secret' } },
    { result: { ...rule.result, field: 'prototype.foo' } }, { result: { ...rule.result, format: 'html' } },
    { poll: { job: 'id', path: '//example.invalid/{id}', state: 'status', done: 'ok', failed: ['error'] } },
    { action: 'unknown' }, { id: '__proto__' }, { usdPerCall: -1 }, { options: { size: [] } },
  ]) assert.throws(() => parseManifest({ version: 1, routes: [{ ...rule, ...patch }] }))
  assert.throws(() => parseManifest(doc(rule, rule)))
  assert.throws(() => parseManifest({ version: 2, routes: [] }))
})

test('preview checks revision and binding, saving and replacing a route require a separate opt-in', async t => {
  const { ctx, config, run, flags, exec, profile, store, save, env } = await fixture(t)
  assert(await config.available())
  assert(!await run.available())
  const help = await config.help({}, 'full-access')
  assert(!JSON.stringify(help).includes(secret))
  const draft = { revision: store.revision, upsert: [search] }
  const preview = await config.help(draft, 'full-access') as Delta
  assert.deepEqual(preview.insert, [search.id])
  assert.equal(store.value.mediaManifest, '')
  await assert.rejects(config.run({ ...draft, upsert: [rule], digest: preview.digest }, exec, noop))
  await assert.rejects(config.run({ ...draft, digest: preview.digest }, exec, () => { throw new Error('refused') }))
  await config.run({ ...draft, digest: preview.digest }, exec, noop)
  await assert.rejects(config.run({ ...draft, digest: preview.digest }, exec, noop))
  assert(!store.value.mediaManifest.includes(secret))
  const saved = (await localRoutes(ctx, catalog)).find(v => v.rule.id === search.id)!
  assert.equal(await apiKey(ctx, saved.account!), secret)
  assert(!await run.available())
  await assert.rejects(run.run({ id: search.id, prompt: 'Query' }, exec, noop), /unavailable or disabled/)
  flags[saved.key] = false
  assert(await run.available())
  const summary = await run.help({}, 'full-access')
  assert.deepEqual(JSON.parse(JSON.stringify(summary)), summary)
  const patch = { revision: store.revision, upsert: [rule] }
  const delta = await config.help(patch, 'full-access') as Delta
  await config.run({ ...patch, digest: delta.digest }, exec, noop)
  assert.equal((await localInfo(ctx, catalog)).manifest.routes.length, 2)
  assert(await run.available())
  const address = profile.baseURL
  profile.baseURL = 'https://changed.invalid/v1'
  assert(!await run.available())
  const support = await mediaProviders(ctx, catalog, true, await localRoutes(ctx, catalog))
  assert(support.some(p => p.models.some(m => m.unavailable)))
  assert.equal(mediaTree(support, true).get('search')!.available, 0)
  assert.deepEqual(await mediaProviders(ctx, catalog, false, await localRoutes(ctx, catalog)), [])
  profile.baseURL = address
  const changes = await save({ ...search, path: 'search' })
  assert(!changes.some(c => c.key === saved.key))
  assert(!await run.available())
  assert.deepEqual(flags, {})
  env.clear()
  await assert.rejects(save(rule))
  await save()
  assert.equal(store.value.mediaManifest, '')
  assert.deepEqual((await localInfo(ctx, catalog)).manifest.routes, [])
})

test('a local media route follows live multiselect and default changes without reloading its skill', async t => {
  const { ctx, save, run, exec } = await fixture(t)
  const route = (await save(search)).find(r => r.rule.id === search.id)!
  const excluded: Record<string, boolean> = {}
  const control = {
    mediaPreferences: { get: () => ({ search: route.key }) }, mediaExcluded: { get: () => excluded },
    modelAccounts: { get: () => ({}) }, additionalModels: { get: () => ({}) },
  }
  Object.assign(ctx, { get: (id: string) => id === 'openvulcanControl' ? control : undefined })
  const list = async () => (await run.help({}, 'full-access') as {
    routes: { id: string; preferred?: boolean }[] }).routes
  assert((await list()).some(r => r.id === search.id && r.preferred))
  excluded[route.key] = true
  assert.deepEqual(await list(), [])
  await assert.rejects(run.run({ id: search.id, prompt: 'Query' }, exec, noop), /unavailable or disabled/)
  delete excluded[route.key]
  assert(await run.available())
})

test('a removed media account cannot fall back to the default account or reuse an earlier preview', async t => {
  const { ctx, save, run, exec, store, profile, flags } = await fixture(t)
  const source = sources(ctx, catalog).find(s => s.id === id)!
  const extra = await add(ctx.credentials, id, source.binding, 'Second', { type: 'api_key', key: 'secondary-key' })
  const second = { ...search, account: extra.id }
  const routes = await save(second)
  const row = routes.find(r => r.rule.id === search.id)!
  assert.equal(await apiKey(ctx, row.account!), 'secondary-key')
  flags[row.key] = false
  assert(await run.available())
  await remove(ctx.credentials, extra.id)
  assert(!await run.available())
  await assert.rejects(run.run({ id: search.id, prompt: 'Query' }, exec, noop))
  const before = await applyManifest(ctx, catalog, doc(rule), store.revision)
  profile.baseURL = 'https://new.example.invalid'
  await assert.rejects(applyManifest(ctx, catalog, doc(rule), store.revision, before.digest, noop))
  assert.deepEqual((await localInfo(ctx, catalog)).manifest.routes, [second])
})

test('configuration accepts templates for a built-in API entry and keeps local changes out of signed providers', async t => {
  const { ctx, save, flags, run, env } = await fixture(t)
  const provider = 'openai'
  env.set('OPENAI_API_KEY', 'api-key-fixture')
  Object.assign(ctx.llm, { listConfigurableProviders: () => [{ provider, displayName: 'OpenAI', declared: false,
    defaultBaseURL: 'https://api.openai.com/v1', nativeAuth: { env: ['OPENAI_API_KEY'] },
    settingsNs: 'pi', settingsPath: ['providers', provider] }] })
  const existing = { ...search, provider, account: provider }
  const routes = await save(existing)
  const row = routes.find(r => r.rule.id === search.id)!
  assert.equal(row.account?.origin, 'https://api.openai.com')
  assert.equal(row.account?.basePath, '/v1/')
  assert.deepEqual(catalog.info().providers, [])
  flags[row.key] = false
  assert(await run.available())
  env.delete('OPENAI_API_KEY')
  assert(!await run.available())
})

test('custom image and search routes issue only the selected request and decode into the workspace', async t => {
  const { save, run, home, exec, flags } = await fixture(t)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
  for (const route of await save(rule, search)) flags[route.key] = false
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push(url)
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + secret)
    assert.equal(init.redirect, 'error')
    assert.equal(init.method, 'POST')
    const body = JSON.parse(String(init.body))
    if (url.endsWith('/find')) {
      assert.deepEqual(body, { query: 'Find' })
      return Response.json({ data: ['item'] })
    }
    assert.deepEqual(body, { model: rule.model, prompt: 'Sample', size: '1536x1024', response_format: 'b64_json' })
    return Response.json({ data: [{ b64_json: png.toString('base64') }] })
  })
  const params = { id: rule.id, prompt: 'Sample', output: 'out.png', options: { size: '1536x1024' } }
  await assert.rejects(run.run({ ...params, output: '../escape.png' }, exec, noop))
  await assert.rejects(run.run({ ...params, options: { size: 12 } }, exec, noop))
  await assert.rejects(run.run({ ...params, provider: 'other' }, exec, noop))
  assert.equal(calls.length, 0)
  await run.run(params, exec, noop)
  assert.deepEqual(await readFile(join(home, 'out.png')), png)
  await assert.rejects(run.run(params, exec, noop))
  const result = await run.run({ id: search.id, prompt: 'Find' }, exec, noop)
  assert.deepEqual((result as { result: string[] }).result, ['item'])
  assert.deepEqual(calls, ['https://example.invalid/v1/images/generations', 'https://example.invalid/v1/find'])
})

test('multipart transcription and asynchronous job polling preserve credential and submit only once', async t => {
  const { save, run, home, exec, flags } = await fixture(t)
  const speech: Rule = { ...search, action: 'transcribe', auth: 'x-api-key', protocol: 'multipart', path: 'submit',
    file: { format: 'wav', encoding: 'binary' }, body: { file: '$file', model: '$model' },
    poll: { job: 'job', path: 'jobs/{id}', state: 'status', done: 'ok', failed: ['error'] },
    result: { type: 'text', field: 'transcript' }, usdPerCall: 0.01 }
  for (const route of await save(speech)) flags[route.key] = false
  const calls: string[] = []
  await writeFile(join(home, 'in.wav'), 'RIFF0000WAVE')
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get('x-api-key'), secret)
    calls.push(init.method + ' ' + url)
    if (init.method === 'POST') {
      assert(init.body instanceof FormData && init.body.get('file') instanceof Blob)
      return Response.json({ job: '123' })
    }
    return Response.json({ status: 'ok', transcript: 'Fixture' })
  })
  const result = await run.run({ id: speech.id, file: 'in.wav' }, exec, noop)
  assert.deepEqual(result, { id: speech.id, model: speech.model, account: id, result: 'Fixture', estimated_usd: 0.01 })
  assert.deepEqual(calls, ['POST https://example.invalid/v1/submit', 'GET https://example.invalid/v1/jobs/123'])
})

function publicDownloads(t: TestContext, files: Record<string, Buffer>) {
  const resolver = t.mock.method(dns, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }])
  const download = t.mock.method(https, 'get', (url: URL, options: https.RequestOptions, cb: (body: Readable) => void) => {
    assert.equal(options.headers, undefined)
    assert.equal(url.origin, 'https://cdn.example.com')
    cb(Object.assign(Readable.from([files[url.pathname.slice(1)]!]), { statusCode: 200 }))
    return new EventEmitter()
  })
  syncBuiltinESMExports()
  t.after(() => {
    resolver.mock.restore()
    download.mock.restore()
    syncBuiltinESMExports()
  })
}

async function studioFixture(t: TestContext) {
  const { ctx, exec, home, flags } = await fixture(t)
  const seed = seedCatalog()
  const source = sources(ctx, seed).find(s => s.id === studioId)!
  const accounts = await Promise.all(['alpha', 'beta'].map(async name => {
    const row = { ...newProfile(studioId, source.binding, name), workspaceId: 'ws-' + name }
    await saveNew(ctx.credentials, row, { type: 'api_key', key: 'fixture-' + name })
    return row
  }))
  const targets: Record<string, UtilityTarget> = {}
  const pinned: Record<string, string> = {}
  const disabled: Record<string, boolean> = {}
  const control = { ...ctx.get('openvulcanControl'), utilityModels: { get: () => targets },
    mediaAccountChoices: { get: () => pinned }, modelAccounts: { get: () => disabled } }
  Object.assign(ctx, { openvulcanControl: control, get: (name: string) => name === 'openvulcanControl' ? control : undefined })
  const run = mediaSkills(ctx, seed, () => catalogMedia(seed, flags, {})).find(s => s.name === 'media_run')!
  const list = () => run.help({}, 'full-access') as Promise<{ routes: {
    id: string; action: string; model: string; account: string; output: string; file: string; prompt: boolean
  }[] }>
  return { ctx, source, seed, exec, home, flags, pinned, disabled, targets, list, run,
    alpha: accounts[0]!, beta: accounts[1]!, utilities: utilityService(ctx, seed) }
}

test('Model Studio specialized models use the chosen account without AI access, implicit defaults or fallback', async t => {
  const { ctx, source, exec, flags, disabled, targets, run, alpha, beta, utilities } = await studioFixture(t)
  for (const invalid of ['', 'ws-a.b', 'ws-b/a', 'ws-@other', 'token-plan', 'ws-', 'ws-abc:8080']) {
    assert.throws(() => studioWorkspace(invalid))
  }
  await rename(ctx.credentials, beta, 'second')
  const choices = await utilities.list()
  assert(choices.every(c => !source.gateway?.models.some(m => m.id === c.model)))
  assert(!JSON.stringify(choices).includes('fixture-'))
  assert.deepEqual(flags, {})
  assert(!await run.available())
  const first = choices.find(c => c.kind === 'embedding' && c.account === alpha.id)!
  const second = choices.find(c => c.model === first.model && c.account === beta.id)!
  assert.equal(second.label, 'second')
  const { signal } = exec
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const target = new URL(url)
    const row = [alpha, beta].find(r => studioOrigin(r.workspaceId) === target.origin)!
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer fixture-' + row.label)
    assert.equal(init.redirect, 'error')
    calls.push(row.id)
    const body = JSON.parse(String(init.body))
    assert(choices.some(c => c.model === body.model && c.account === row.id))
    if (target.pathname.endsWith('/embeddings')) {
      assert.deepEqual(body.input, ['a', 'b'])
      return Response.json({ data: [{ index: 1, embedding: [2] }, { index: 0, embedding: [1] }] })
    }
    if (target.pathname.endsWith('/text-rerank')) {
      assert.deepEqual(body.input, { query: 'q', documents: ['a'] })
      return Response.json({ output: { results: [{ index: 0, relevance_score: 0.8 }] } })
    }
    assert.equal(target.pathname, '/compatible-mode/v1/systemone')
    assert.equal(body.questions.ok.type, 'noul')
    return Response.json({ answers: { ok: { noul: true } } })
  })
  await assert.rejects(utilities.embed(['a', 'b'], signal))
  await assert.rejects(utilities.rerank('q', ['a'], signal, first))
  targets.embedding = first
  assert.deepEqual(await utilities.embed(['a', 'b'], signal), [[1], [2]])
  targets.embedding = second
  await utilities.embed(['a', 'b'], signal)
  assert.deepEqual(await utilities.rerank('q', ['a'], signal, choices.find(c => c.kind === 'rerank' && c.account === alpha.id)),
    [{ index: 0, relevance_score: 0.8 }])
  assert.deepEqual(await utilities.decide('state', { ok: { type: 'noul' } }, signal,
    choices.find(c => c.kind === 'decision' && c.account === beta.id)), { ok: { noul: true } })
  disabled[beta.id] = false
  await assert.rejects(utilities.embed(['a', 'b'], signal))
  assert(!(await utilities.list('embedding')).some(c => c.account === beta.id))
  delete disabled[beta.id]
  await remove(ctx.credentials, beta.id)
  await assert.rejects(utilities.embed(['a', 'b'], signal))
  assert.deepEqual(calls, [alpha.id, beta.id, alpha.id, beta.id])
})

test('Model Studio checks per-model opt-in and account binding before dispatch and covers signed media formats', async t => {
  const { ctx, seed, exec, home, flags, pinned, disabled, list, run, alpha, beta } = await studioFixture(t)
  const captured: import('../packages/media/meter.ts').MediaEvent[] = []
  const get = ctx.get.bind(ctx)
  Object.assign(ctx,{ get:(key:string)=> key === 'openvulcanMediaUsage' ? (e:typeof captured[number])=>captured.push(e) : get(key) })
  const provider = (await mediaProviders(ctx, seed)).find(p => p.id === studioId)!
  assert(provider.models.length && provider.models.every(m => m.accounts?.length === 2))
  assert.deepEqual((await list()).routes, [])
  const image = provider.models.find(m => m.operation === 'image_gen')!
  const id = image.key + '/' + beta.id
  const params = { id, prompt: 'Test', output: 'result.png' }
  await assert.rejects(run.run(params, exec, noop), /unavailable or disabled/)
  flags[image.key] = false
  pinned[image.key] = alpha.id
  await assert.rejects(run.run(params, exec, noop), /unavailable or disabled/)
  pinned[image.key] = beta.id
  assert.deepEqual((await list()).routes.map(r => r.id), [id])
  disabled[beta.id] = false
  assert.deepEqual((await list()).routes, [])
  delete disabled[beta.id]
  await assert.rejects(run.run(params, exec, () => { pinned[image.key] = alpha.id }), /selection changed/)
  for (const m of provider.models) { flags[m.key] = false; pinned[m.key] = beta.id }
  const { routes } = await list()
  assert.equal(routes.length, provider.models.length)
  const files: Record<string, Buffer> = { png: Buffer.from('89504e470d0a1a0a', 'hex'),
    mp4: Buffer.from('000000186674797069736f6d', 'hex'), mp3: Buffer.from('ID3test'),
    glb: Buffer.from('676c54460200000018000000040000004a534f4e7b7d2020', 'hex') }
  await writeFile(join(home, 'input.png'), files.png!)
  await writeFile(join(home, 'input.wav'), 'RIFF0000WAVE')
  publicDownloads(t, files)
  const cdn = 'https://cdn.example.com/'
  const jobs = new Map<string, object>()
  const submitted = new Set<string>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const request = new Request(url, init)
    const base = studioOrigin(beta.workspaceId) + '/api/v1/'
    assert(url.startsWith(base))
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-beta')
    if (request.method === 'GET') {
      const result = jobs.get(url)
      assert(result && jobs.delete(url))
      return Response.json({ output: { task_status: 'SUCCEEDED', ...result } })
    }
    const body = JSON.parse(String(init.body))
    const model = provider.models.find(m => m.id === body.model)!
    assert(!submitted.has(body.model))
    submitted.add(body.model)
    if (['music_gen', 'model_3d', 'video_gen'].includes(model.operation!)) {
      assert.equal(request.headers.get('X-DashScope-Async'), 'enable')
      const music = model.operation === 'music_gen'
      const tripo = model.operation === 'model_3d'
      assert(url.endsWith(music ? '/music-generation/music-synthesis' : tripo ? '/video-generation/3d-generation'
        : '/video-generation/video-synthesis'))
      const task_id = 'job-' + submitted.size
      jobs.set(base + 'tasks/' + task_id, music ? { audio_url: cdn + 'mp3' } :
        tripo ? { results: [{ model_url: cdn + 'glb' }] } : { video_url: cdn + 'mp4' })
      return Response.json({ output: { task_id } })
    }
    if (model.operation === 'speech' || model.operation === 'audio_gen') {
      if (model.operation === 'speech') assert(body.input.voice.endsWith('_v3.1'))
      else assert.deepEqual(body.input, { text_prompt: 'Fixture', format: 'mp3' })
      return Response.json({ output: { audio: { url: cdn + 'mp3' } } })
    }
    if (model.operation === 'transcribe') return Response.json({ output: { text: 'ok' }, usage:{ input_tokens:50, output_tokens:10, total_tokens:60 } })
    const content = model.operation === 'audio_read' ? [{ text: 'ok' }] : [{ image: cdn + 'png' }]
    return Response.json({ output: { choices: [{ message: { content } }] } })
  })
  await Promise.all(routes.map(async (route, index) => {
    const output = route.output && 'asset-' + index + '.' + route.output
    const value = await run.run({ id: route.id, ...(route.prompt && { prompt: 'Fixture' }),
      ...(route.file && { file: 'input.' + route.file }), ...(output && { output }) }, exec, noop) as { result?: string }
    if (output) assert.deepEqual(await readFile(join(home, output)), files[route.output])
    else assert.equal(value.result, 'ok')
  }))
  assert.equal(jobs.size, 0)
  assert.equal(submitted.size, routes.length)
  const done = captured.filter(e=>e.detail.status==='completed')
  assert.equal(done.length,routes.length)
  assert(done.every(e=>e.provider===beta.id && e.detail.service===studioId))
  assert.equal(done.find(e=>e.detail.action==='transcribe')?.detail.totalTokens,60)
  for (const e of captured.filter(e=>e.detail.status==='submitted')) assert(done.some(d=>d.id===e.id && d.model===e.model))
  assert.doesNotMatch(JSON.stringify(captured),/fixture-beta|Fixture|cdn.example.com|input.wav/)
  flags[image.key] = true
  await assert.rejects(run.run(params, exec, noop), /unavailable or disabled/)
})

test('Token Rhythm keeps chat, sync images and asynchronous video separate for one managed credential', async t => {
  const { ctx, exec, home } = await fixture(t)
  const seed = seedCatalog()
  const rows = collectMedia(t,ctx)
  const source = sources(ctx, seed).find(s => s.id === 'tokenrhythm')!
  const run = mediaSkills(ctx, seed, () => catalogMedia(seed, 'native')).find(s => s.name === 'media_run')!
  assert(source.managed && source.maintained && source.key && !source.oauth)
  assert(!await run.available!())
  const account = await add(ctx.credentials, source.id, source.binding, 'Rhythm', { type: 'api_key', key: secret })
  const group = (await mediaProviders(ctx, seed)).find(p => p.id === source.id)!
  const chat = source.gateway!.models
  assert(chat.length && chat.every(m => m.api === 'openai-completions'))
  assert(group.models.every(m => m.billing === 'api' && !chat.some(c => c.id === m.id)))
  const files = { png: Buffer.from('89504e470d0a1a0a', 'hex'), mp4: Buffer.from('000000186674797069736f6d', 'hex') }
  publicDownloads(t, files)
  const base = 'https://tokenrhythm.studio/v1/'
  const calls = new Set<string>()
  const jobs = new Set<string>()
  const keys = new Set<string>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const req = new Request(url, init)
    assert.equal(req.headers.get('authorization'), 'Bearer ' + secret)
    assert.equal(req.redirect, 'error')
    assert(!req.headers.has('X-DashScope-Async'))
    if (req.method === 'GET') {
      assert(jobs.delete(url))
      assert(!req.headers.has('Idempotency-Key'))
      return Response.json({ status: 'succeeded', result: { url: 'https://cdn.example.com/mp4' } })
    }
    const body = await req.json()
    assert(!calls.has(body.model))
    calls.add(body.model)
    if (url === base + 'images/generations') {
      assert.deepEqual(body, { model: body.model, prompt: 'Create', size: '1024x1024', n: 1 })
      return Response.json({ data: [{ url: 'https://cdn.example.com/png' }] })
    }
    assert.equal(url, base + 'videos/generations')
    if (body.model === 'wan3.0-video') {
      assert.deepEqual(body.content, [{ type: 'text', text: 'Create' }])
      assert.equal(body.resolution, '720P')
      assert(!req.headers.has('Idempotency-Key'))
    } else {
      assert.equal(body.input.prompt, 'Create')
      assert.equal(body.parameters.output_format, 'mp4')
      const key = req.headers.get('Idempotency-Key')
      assert(key && !keys.has(key))
      keys.add(key)
    }
    const id = 'job-' + calls.size
    jobs.add(base + 'videos/' + id)
    return Response.json({ id, status: 'queued' }, { status: 202 })
  })
  for (const action of ['video_gen', 'image_gen']) {
    const list = await run.help({ action }, 'unavailable') as { routes: { id: string; model: string }[] }
    assert(list.routes.length)
    assert.deepEqual(new Set(list.routes.map(r => r.model)), new Set(group.models.filter(m => m.operation === action).map(m => m.id)))
    await Promise.all(list.routes.map(async route => {
      const ext = action === 'image_gen' ? 'png' : 'mp4'
      const output = route.model + '.' + ext
      await run.run({ id: route.id, prompt: 'Create', output }, exec, noop)
      assert.deepEqual(await readFile(join(home, output)), files[ext])
    }))
  }
  assert.equal(jobs.size, 0)
  const happywan = (await rows()).find(r=>r.model==='happywan')
  assert.equal(happywan?.media?.amounts.inputSeconds,0)
  assert.equal(happywan?.cost,3/7)
  assert.equal(calls.size, group.models.length)
  await remove(ctx.credentials, account.id)
  assert(!await run.available!())
})

test('Token Plan scopes media to the matching native key, polls only the regional API and never signs downloads', async t => {
  const { ctx, exec, home } = await fixture(t)
  const seed = seedCatalog()
  const provider = 'qwen-token-plan-cn'
  const profile: Record<string, unknown> = { apiKeyEnv: 'TEST_LOCAL_MEDIA', models: [{ id: 'old' }] }
  const route = { provider, settingsNs: 'pi', settingsPath: ['providers', provider], declared: false,
    displayName: 'Team', defaultBaseURL: 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1' }
  Object.assign(ctx.llm, { listConfigurableProviders: () => [route] })
  const stored = ctx.settings.describe()
  Object.assign(ctx.settings, { describe: () => [stored[0], { ns: 'pi', value: { providers: { [provider]: profile } } }] })
  const run = mediaSkills(ctx, seed, () => catalogMedia(seed, 'native')).find(s => s.name === 'media_run')!
  const list = await mediaProviders(ctx, seed)
  const group = list.find(p => p.id === provider)!
  assert(group.models.length)
  assert(!list.some(p => p.id.startsWith('qwen-token-plan') && p.id !== provider))
  assert(await run.available!())
  const videos = await run.help({ action: 'video_gen' }, 'unavailable') as { routes: { model: string; action: string }[] }
  assert(videos.routes.length && videos.routes.every(r => r.action === 'video_gen'))
  assert.deepEqual(new Set(videos.routes.map(r => r.model)),
    new Set(group.models.filter(m => m.operation === 'video_gen').map(m => m.id)))
  await assert.rejects(run.help({ action: 'unknown' }, 'unavailable'))
  const wav = Buffer.from('RIFF0000WAVEdata')
  const files: Record<string, Buffer> = {
    png: Buffer.from('89504e470d0a1a0a', 'hex'), mp3: Buffer.from('ID3voice'),
    mp4: Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex'),
  }
  await writeFile(join(home, 'input.wav'), wav)
  await writeFile(join(home, 'input.png'), files.png!)
  publicDownloads(t, files)
  const cdn = 'https://cdn.example.com/'
  const base = 'https://token-plan.cn-beijing.maas.aliyuncs.com/api/v1/'
  const jobs = new Set<string>()
  const calls = new Set<string>()
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const req = new Request(url, init)
    assert.equal(req.redirect, 'error')
    assert.equal(req.headers.get('authorization'), 'Bearer ' + secret)
    if (req.method === 'GET') {
      assert(jobs.delete(url))
      assert(!req.headers.has('X-DashScope-Async'))
      return Response.json({ output: { task_status: 'SUCCEEDED', video_url: cdn + 'mp4' } })
    }
    const body = await req.json()
    assert(!calls.has(body.model))
    calls.add(body.model)
    const model = group.models.find(m => m.id === body.model)!
    if (model.operation === 'video_gen') {
      assert.equal(url, base + 'services/aigc/video-generation/video-synthesis')
      assert.equal(req.headers.get('X-DashScope-Async'), 'enable')
      assert.equal(body.input.prompt, 'Create')
      if (model.id.endsWith('i2v') || model.id.endsWith('r2v')) {
        assert.equal(body.input.media[0].type, model.id.endsWith('i2v') ? 'first_frame' : 'reference_image')
        assert.match(body.input.media[0].url, /^data:image\/png;base64,/)
      } else assert.equal(body.input.media, undefined)
      const task_id = 'test-' + calls.size
      jobs.add(base + 'tasks/' + task_id)
      return Response.json({ output: { task_id, task_status: 'PENDING' } })
    }
    assert(!req.headers.has('X-DashScope-Async'))
    if (model.operation === 'speech') {
      assert.equal(url, base + 'services/audio/tts/SpeechSynthesizer')
      assert.equal(body.input.text, 'Create')
      assert.equal(body.input.format, 'mp3')
      return Response.json({ output: { audio: { url: cdn + 'mp3' } } })
    }
    assert.equal(url, base + 'services/aigc/multimodal-generation/generation')
    const input = body.input.messages[0].content[0]
    if (model.operation === 'transcribe') {
      assert.equal(input.input_audio.data, 'data:audio/wav;base64,' + wav.toString('base64'))
      assert.equal(body.parameters.format, 'wav')
      return Response.json({ output: { text: 'ok' } })
    }
    assert.equal(input.text, 'Create')
    return Response.json({ output: { choices: [{ message: { content: [{ image: cdn + 'png' }] } }] } })
  })
  await Promise.all(group.models.map(async m => {
    const id = m.key + '/' + provider
    if (m.operation === 'transcribe') {
      const value = await run.run({ id, file: 'input.wav' }, exec, noop) as { result: string }
      assert.equal(value.result, 'ok')
      return
    }
    const ext = m.operation === 'speech' ? 'mp3' : m.operation === 'video_gen' ? 'mp4' : 'png'
    const output = m.id + '.' + ext
    const input = /[ir]2v$/.test(m.id) ? { file: 'input.png' } : {}
    await run.run({ id, prompt: 'Create', output, ...input }, exec, noop)
    assert.deepEqual(await readFile(join(home, output)), files[ext])
  }))
  assert.equal(calls.size, group.models.length)
  assert.equal(jobs.size, 0)
  profile.baseURL = 'https://other.example.com/v1'
  assert(!await run.available!())
  delete profile.baseURL
  profile.headers = { 'x-custom': 'value' }
  assert(!await run.available!())
  delete profile.headers
  route.declared = true
  assert(!await run.available!())
})

for (const [provider, base] of Object.entries({
  'stepfun-cn': 'https://api.stepfun.com/v1/',
  'stepfun-global': 'https://api.stepfun.ai/v1/',
  'stepfun-plan-cn': 'https://api.stepfun.com/step_plan/v1/',
  'stepfun-plan-global': 'https://api.stepfun.ai/step_plan/v1/',
})) {
  test(provider + ' media follows live account availability and per-model exclusions', async t => {
    const { ctx, exec, home } = await fixture(t)
    const seed = seedCatalog()
    const source = sources(ctx, seed).find(s => s.id === provider)!
    const excluded: Record<string, boolean> = {}
    const run = mediaSkills(ctx, seed, () => catalogMedia(seed, excluded)).find(s => s.name === 'media_run')!
    const models = seed.provider('stepfun')!.media!.find(e => e.providerId === provider)!.models
    const key = (m: typeof models[number]) => provider + '/media/' + m.action + '/' + m.id
    for (const m of models) excluded[key(m)] = false
    assert(!await run.available!())
    assert.equal(source.maintained, true)
    const row = await add(ctx.credentials, source.id, source.binding, 'Step', { type: 'api_key', key: secret })
    const list = await mediaProviders(ctx, seed, false)
    const step = list.find(p => p.id === provider)!
    assert.deepEqual(step.models.map(m => m.key), models.map(key))
    assert(!list.some(p => p.id.startsWith('stepfun-') && p.id !== provider))
    assert(await run.available!())
    const wav = Buffer.from('RIFF0000WAVEdata')
    await writeFile(join(home, 'sample.wav'), wav)
    const sent: string[] = []
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const request = new Request(url, init)
      assert.equal(request.redirect, 'error')
      assert.equal(request.headers.get('authorization'), 'Bearer ' + secret)
      assert(url.startsWith(base))
      if (url.endsWith('/audio/transcriptions')) {
        const form = await request.formData()
        const file = form.get('file')
        assert(file instanceof Blob)
        assert.deepEqual(Buffer.from(await file.arrayBuffer()), wav)
        assert.equal(form.get('model'), 'step-asr')
        sent.push(String(form.get('model')))
        return Response.json({ text: 'complete' })
      }
      const payload = await request.json()
      sent.push(payload.model ?? payload.audio.input.transcription.model)
      if (url.endsWith('/audio/asr/sse')) {
        assert.equal(payload.audio.data, wav.toString('base64'))
        assert.equal(request.headers.get('accept'), 'text/event-stream')
        return new Response('data: {"type":"transcript.text.done","text":"complete"}\n\n',
          { headers: { 'content-type': 'text/event-stream' } })
      }
      if (url.endsWith('/chat/completions')) {
        assert.equal(payload.messages[0].content[0].input_audio.data, 'data:audio/wav;base64,' + wav.toString('base64'))
        return Response.json({ choices: [{ message: { content: 'complete' } }] })
      }
      if (payload.model === 'stepaudio-3-gen') {
        assert.equal(url, base + 'audio/generate')
        assert.equal(payload.scripts[0].text, 'Read')
      } else {
        assert.equal(url, base + 'audio/speech')
        assert.equal(payload.input, 'Read')
      }
      assert.equal(payload.response_format, 'mp3')
      return new Response('ID3fixture')
    })
    for (const model of models) {
      const id = key(model) + '/' + row.id
      const params = model.action === 'speech' ? { id, prompt: 'Read', output: model.id + '.mp3' } :
        { id, file: 'sample.wav', ...(model.action === 'audio_read' ? { prompt: 'Summarize' } : {}) }
      const result = await run.run(params, exec, noop) as { result?: string }
      if (model.action !== 'speech') assert.equal(result.result, 'complete')
      excluded[key(model)] = true
      await assert.rejects(run.run(params, exec, noop))
    }
    assert.deepEqual(sent, models.map(model => model.id))
    assert(!await run.available!())
  })
}

test('OpenDesign audio holds preserve saved rules, other operations and unrelated providers', async t => {
  const { ctx, store } = await fixture(t)
  const seed = seedCatalog()
  const api = sources(ctx, seed).find(s => s.id === 'open-design')!
  const profile = await add(ctx.credentials, api.id, api.binding, 'Audio', { type: 'api_key', key: 'fixture-only' })
  const { targets } = await localInfo(ctx, seed)
  const target = targets.find(item => item.account === profile.id)!
  const custom = targets.find(item => item.provider === id)!
  assert(target && custom)
  const model = 'gpt-6.3-astra'
  const routes = doc({ ...example(target, 'audio_read'), model, id: 'held' },
    { ...example(target, 'vision'), model, id: 'vision' }, { ...example(custom, 'audio_read'), model, id: 'custom' })
  const { digest } = await applyManifest(ctx, seed, routes, store.revision)
  await applyManifest(ctx, seed, routes, store.revision, digest, noop)
  assert.equal((await localInfo(ctx, seed)).manifest.routes.length, 3)
  assert.deepEqual((await localRoutes(ctx, seed)).map(r => r.rule.id), ['vision', 'custom'])
})

test('OpenDesign external MP4 reading requires a verified chat model and explicit selection, independent of generation', async t => {
  const { ctx, exec, flags, home } = await fixture(t)
  const seed = seedCatalog()
  const api = sources(ctx, seed).find(s => s.id === 'open-design')!
  const profile = await add(ctx.credentials, api.id, api.binding, 'Video', { type: 'api_key', key: 'fixture-video' })
  await add(ctx.credentials, api.id, api.binding, 'Text', { type: 'api_key', key: 'fixture-no-video' })
  const video = Buffer.from('\x00\x00\x00\x18ftypisom')
  await writeFile(join(home, 'clip.mp4'), video)
  await writeFile(join(home, 'fake.mp4'), 'invalid')
  const rows = collectMedia(t,ctx)
  const id = 'gemini-3.7-flash'
  const blocked = 'gemini-4-carbon'
  let posts = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const request = new Request(url, init)
    const key = request.headers.get('authorization')
    if (url.endsWith('/models')) {
      const inputs = key === 'Bearer fixture-video' ? ['text', 'video'] : ['text']
      return Response.json({ data: [id, blocked, 'unknown'].map(model =>
        ({ id: model, enabled: true, kind: 'chat', architecture: { input_modalities: inputs } })) })
    }
    posts++
    assert.equal(key, 'Bearer fixture-video')
    assert.equal(url, 'https://amr-link.open-design.ai/v1/chat/completions')
    assert.deepEqual(await request.json(), { model: id, messages: [{ role: 'user', content: [
      { type: 'text', text: 'watch' }, { type: 'video_url', video_url: { url: 'data:video/mp4;base64,' + video.toString('base64') } },
    ] }] })
    return Response.json({ choices: [{ message: { content: 'seen' } }], usage:{prompt_tokens:100,completion_tokens:5,total_tokens:105,prompt_tokens_details:{cached_tokens:90}} })
  })
  const providers = await mediaProviders(ctx, seed, true)
  const readers = providers.find(p => p.id === api.id)!.models.filter(m => m.operation === 'video_read')
  assert.deepEqual(readers.map(m => m.id), [id])
  assert.deepEqual(readers[0]?.accounts?.map(a => a.account), [profile.id])
  const run = mediaSkills(ctx, seed, () => catalogMedia(seed, flags)).find(s => s.name === 'media_run')!
  flags[api.id + '/media/video_read/' + blocked] = false
  assert(!await run.available!())
  flags[readers[0]!.key] = false
  const { routes } = await run.help({ action: 'video_read' }, 'unavailable') as { routes: { id: string; file: string }[] }
  assert.equal(routes.length, 1)
  assert.equal(routes[0]?.file, 'mp4')
  const args = { id: routes[0]!.id, file: 'clip.mp4', prompt: 'watch' }
  await assert.rejects(run.run({ ...args, file: 'fake.mp4' }, exec, noop))
  assert.equal((await run.run(args, exec, noop) as { result: string }).result, 'seen')
  const [row] = await rows()
  assert.equal(row?.media?.action,'video_read')
  assert.deepEqual([row?.input,row?.read,row?.output,row?.total],[10,90,5,105])
  assert.ok(row?.cost && row.charge?.rule)
  const { input,read,output } = row.charge.rule.rates
  assert.ok(Math.abs(row.cost-(input!*10+read!*90+output!*5)/1e6)<1e-14)
  assert.equal(posts, 1)
})

test('OpenDesign audio requires a signed chat protocol, account audio grant and explicit AI selection', async t => {
  const { ctx, exec, flags, home } = await fixture(t)
  const seed = seedCatalog()
  const api = sources(ctx, seed).find(s => s.id === 'open-design')!
  const oauth = sources(ctx, seed).find(s => s.id === 'open-design-account')!
  const direct = await add(ctx.credentials, api.id, api.binding, 'Audio', { type: 'api_key', key: 'audio-api' })
  await add(ctx.credentials, api.id, api.binding, 'Text', { type: 'api_key', key: 'audio-denied' })
  const account = await add(ctx.credentials, oauth.id, oauth.binding, 'Account', { type: 'oauth', access: 'audio-runtime',
    refresh: '', expires: Number.MAX_SAFE_INTEGER, controlKey: 'never-forward' })
  const wav = Buffer.from('RIFF....WAVE')
  const mp3 = Buffer.from('ID3example')
  await writeFile(join(home, 'sample.wav'), wav)
  await writeFile(join(home, 'sample.MP3'), mp3)
  await writeFile(join(home, 'invalid.wav'), mp3)
  const root = 'https://amr-link.open-design.ai/v1/'
  const rows = collectMedia(t,ctx)
  const chat = 'gemini-3.7-flash'
  const responsesModel = 'gpt-6.2-sol'
  const disabledDesignAudio = new Map(api.gateway!.models.filter(m => inputEvidence(m, 'audio')?.failed).map(m => [m.id, m]))
  assert(disabledDesignAudio.size > 0)
  const grant = (id: string, inputs: unknown = ['text', 'audio']) =>
    ({ id, kind: 'chat', enabled: true, architecture: { input_modalities: inputs } })
  let listings = 0
  let posts = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const request = new Request(url, init)
    const key = request.headers.get('authorization')
    assert.equal(request.redirect, 'error')
    if (url === root + 'models') {
      listings++
      const held = [...disabledDesignAudio.keys()].map(id => grant(id))
      return Response.json({ data: key === 'Bearer audio-api'
        ? [grant(chat), grant('unsigned'), grant('claude-haiku-5.5'), { ...grant(responsesModel), enabled: false }, ...held]
        : key === 'Bearer audio-runtime' ? [grant(responsesModel), grant(chat, ['text']), ...held]
          : [grant(responsesModel, 'audio'), { ...grant(chat), kind: 'image' }] })
    }
    posts++
    const body = await request.json()
    assert.equal(request.method, 'POST')
    if (url === root + 'responses') {
      assert.equal(key, 'Bearer audio-runtime')
      assert.equal(body.model, responsesModel)
      assert.equal(body.store, false)
      assert(!body.messages)
      const content = body.input[0].content
      assert.deepEqual(content[1], { type: 'input_audio', audio_url: 'data:audio/wav;base64,' + wav.toString('base64') })
      if (content[0].text === 'error') return Response.json({ error: { code: 'upstream_error', message: key } }, { status: 400 })
      if (content[0].text === 'incomplete') return Response.json({ status: 'incomplete', output: [] })
      assert.deepEqual(content[0], { type: 'input_text', text: 'listen' })
      return Response.json({ status: 'completed', usage:{input_tokens:20,output_tokens:4,total_tokens:24},output: [{ type: 'reasoning' },
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'heard' }] }] })
    }
    assert.equal(key, 'Bearer audio-api')
    assert.equal(url, root + 'chat/completions')
    assert.equal(body.model, chat)
    const content = body.messages[0].content
    assert.deepEqual(content[0], { type: 'text', text: 'listen' })
    assert.deepEqual(content[1], { type: 'input_audio', input_audio: { data: mp3.toString('base64'), format: 'mp3' } })
    return Response.json({ choices: [{ message: { content: 'recognized' } }], usage:{prompt_tokens:45,completion_tokens:10,total_tokens:55} })
  })
  const providers = await mediaProviders(ctx, seed, true)
  const audio = providers.flatMap(p => p.models.filter(m => m.operation === 'audio_read' && p.id.startsWith('open-design')))
  assert.equal(audio.length, 2)
  const gemini = audio.find(m => m.id === chat)!
  const gpt = audio.find(m => m.id === responsesModel)!
  assert.deepEqual(gemini.inputFormats, ['wav', 'mp3'])
  assert.equal(gemini.billing, undefined)
  assert.deepEqual(gemini.accounts?.map(a => a.account), [direct.id])
  assert.deepEqual(gpt.accounts?.map(a => a.account), [account.id])
  const run = mediaSkills(ctx, seed, () => catalogMedia(seed, flags)).find(s => s.name === 'media_run')!
  for (const [profile, key] of [[direct, 'audio-api'], [account, 'audio-runtime']] as const) {
    const grants = await designGrants(key)
    for (const id of disabledDesignAudio.keys()) {
      assert.equal(designGranted(grants, id, 'chat'), true)
      assert.equal(designGranted(grants, id, 'audio', disabledDesignAudio.get(id)), false)
      assert(!audio.some(m => m.id === id))
      const previous = profile.provider + '/media/audio_read/' + id
      flags[previous] = false
      assert(!catalogMedia(seed, flags, { audio_read: previous })[previous])
      await assert.rejects(run.run({ id: previous + '/' + profile.id, file: 'sample.wav', prompt: 'listen' }, exec, noop), /disabled/)
    }
  }
  assert(!await run.available!())
  flags[gpt.key] = false
  flags[gemini.key] = false
  const { routes } = await run.help({ action: 'audio_read' }, 'unavailable') as {
    routes: { id: string; model: string; inputFormats: string[]; unverified?: boolean }[] }
  assert.equal(routes.length, 2)
  const response = routes.find(r => r.model === responsesModel)!
  assert.deepEqual(response.inputFormats, ['wav', 'mp3'])
  assert.equal(response.unverified, true)
  const args = { id: response.id, file: 'sample.wav', prompt: 'listen' }
  for (const file of ['invalid.wav', 'sample.ogg', '../sample.wav', undefined]) {
    await assert.rejects(run.run({ ...args, file }, exec, noop))
  }
  assert.equal(posts, 0)
  assert.equal((await run.run(args, exec, noop) as { result: string }).result, 'heard')
  const other = { ...args, id: routes.find(r => r.model === chat)!.id, file: 'sample.MP3' }
  assert.equal((await run.run(other, exec, noop) as { result: string }).result, 'recognized')
  const audioRows = await rows()
  assert.equal(audioRows.length,2)
  assert.ok(audioRows.some(r=>r.model===chat && r.total===55 && r.cost && r.media?.action==='audio_read'))
  assert.ok(audioRows.some(r=>r.model===responsesModel && r.total===24 && r.cost===undefined && r.charge?.missing==='pending'))
  await assert.rejects(run.run({ ...args, prompt: 'error' }, exec, noop), err => {
    assert(err instanceof Error)
    assert.match(err.message, /HTTP 400/)
    assert.doesNotMatch(err.message, /audio-runtime/)
    return true
  })
  await assert.rejects(run.run({ ...args, prompt: 'incomplete' }, exec, noop))
  flags[gpt.key] = true
  await assert.rejects(run.run(args, exec, noop), /disabled/)
  assert.equal(posts, 4)
  assert.equal(listings, 3)
})

test('OpenDesign lists media per credential and uses only explicitly selected, signed capabilities', async t => {
  const { ctx, exec, home } = await fixture(t)
  const seed = seedCatalog()
  const api = sources(ctx, seed).find(s => s.id === 'open-design')!
  const oauth = sources(ctx, seed).find(s => s.id === 'open-design-account')!
  const direct = await add(ctx.credentials, api.id, api.binding, 'Direct', { type: 'api_key', key: 'design-api' })
  await add(ctx.credentials, api.id, api.binding, 'Other', { type: 'api_key', key: 'design-limited' })
  const account = await add(ctx.credentials, oauth.id, oauth.binding, 'Account', { type: 'oauth', access: 'design-runtime',
    refresh: '', expires: Number.MAX_SAFE_INTEGER, controlKey: 'never-forward' })
  const rows = collectMedia(t,ctx)
  const seedream = ['seedream-5.5','seedream-5.0-pro']
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  const mp4 = Buffer.from('000000186674797069736f6d', 'hex')
  let listings = 0
  let posts = 0
  let mediaListings = 0
  const base = 'https://amr-link.open-design.ai/'
  const video = base + 'api/v1/media/videos/tasks'
  const media = base + 'api/v1/media/'
  publicDownloads(t, { picture: png })
  let uploads = 0
  const upload = t.mock.method(https, 'request', (url: URL, options: https.RequestOptions, cb: (body: Readable) => void) => {
    assert.equal(url.hostname, 'refly-prod-vela-media.s3.us-east-1.amazonaws.com')
    assert.equal(options.method, 'PUT')
    assert.deepEqual(options.headers, { 'Content-Type': 'image/png', 'Content-Length': png.length })
    return Object.assign(new EventEmitter(), { end(bytes: Buffer) {
      assert.deepEqual(bytes, png)
      uploads++
      cb(Object.assign(Readable.from([]), { statusCode: 200 }))
    } })
  })
  syncBuiltinESMExports()
  t.after(() => { upload.mock.restore(); syncBuiltinESMExports() })
  const videoKeys = new Map([['magi-2', 'Bearer design-api'], ['happywan', 'Bearer design-runtime'], ['wan-2.7', 'Bearer design-api']])
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const request = new Request(url, init)
    const key = request.headers.get('authorization')
    assert(!key?.includes('never-forward'))
    if (url === base + 'v1/models') {
      listings++
      assert.equal(request.method, 'GET')
      assert.equal(request.redirect, 'error')
      return Response.json({ data: key === 'Bearer design-api'
        ? [{ id: 'nano-banana-3', kind: 'image', enabled: true }, { id: 'magi-2', kind: 'video', enabled: true },
          { id: 'wan-2.7', kind: 'video', enabled: true },
          { id: 'unknown', kind: 'image', enabled: true }, ...seedream.map(id=>({id,kind:'image',enabled:true}))]
        : key === 'Bearer design-runtime' ? [{ id: 'happywan', kind: 'video', enabled: true }]
          : [{ id: 'nano-banana-3', kind: 'chat', enabled: true }] })
    }
    if (url === media + 'models') {
      mediaListings++
      const videoProfile = (id: string, res: string) => ({ id, kind: 'video', enabled: true, capabilities: {
        durations: { values: [5, 4, 90] }, ratios: { values: ['16:9'] }, resolutions: { values: [res] },
        max_input_images: 1, ...(id === 'wan-2.7' && { supported_image_roles: ['first_frame'] }),
      } })
      if (key === 'Bearer design-runtime') return Response.json({ models: [videoProfile('happywan', '480p')] })
      assert.equal(key, 'Bearer design-api')
      const square = { aspect_ratio: '1:1', resolution: '4K' }
      const wide = { aspect_ratio: '16:9', resolution: '1K' }
      return Response.json({ models: [...['nano-banana-3',...seedream].map(id=>({ id, kind: 'image', enabled: true, capabilities: {
        edits: true, max_input_images: 1, parameters: { output_format: { values: ['png','jpeg'] },
          thinking_level: { type: 'enum', values: ['minimal','high'] }, headers: { values: ['ignored'] } },
        profiles: { generations: { profiles: [square, wide], default: wide }, edits: { profiles: [square], default: square } },
      } })), videoProfile('magi-2', '1080p'), videoProfile('wan-2.7', '720p')] })
    }
    if (url === media + 'uploads') {
      assert.equal(key, 'Bearer design-api')
      assert.deepEqual(await request.json(), { mime_type: 'image/png', size_bytes: png.length })
      return Response.json({ asset_id: 'ref-id', upload_url: 'https://refly-prod-vela-media.s3.us-east-1.amazonaws.com/put' })
    }
    if (url === media + 'uploads/ref-id/commit') {
      assert(uploads > 0)
      assert.equal(key, 'Bearer design-api')
      return Response.json({})
    }
    if (seedream.some(id=>url===media+'images/tasks/'+id.replace('.','_'))) return Response.json({
      status:'succeeded',model:url.split('/').at(-1)?.replace('_','.'),assets:[{url:'https://cdn.example.com/picture'}] })
    if (url === media + 'images/tasks/img') {
      assert.equal(request.method, 'GET')
      assert.equal(key, 'Bearer design-api')
      return Response.json({ status: 'succeeded', model: 'nano-banana-3', assets: [{ url: 'https://cdn.example.com/picture' }] })
    }
    if (url === media + 'images/tasks/another-model') return Response.json({ status: 'running', model: 'seedream-5.5' })
    if (url === media + 'images/tasks/network-error') throw new Error('Transport failure ' + key)
    if (request.method === 'POST') {
      posts++
      const body = await request.json()
      if (url === media + 'images/generations' || url === media + 'images/edits') {
        assert.equal(key, 'Bearer design-api')
        assert(request.headers.has('Idempotency-Key'))
        assert(!('size' in body))
        assert.equal(body.output_format, 'png')
        assert.deepEqual(body.output, { resolution: '4K', aspect_ratio: '1:1' })
        if (url.endsWith('edits')) {
          assert.deepEqual(body.images, ['ref-id'])
          assert.equal(body.thinking_level, 'high')
        } else assert(!('images' in body))
        return Response.json({ task_id: seedream.includes(body.model) ? body.model.replace('.','_') : 'img', status: 'queued' }, { status: 202 })
      }
      assert.equal(url, video)
      assert.equal(key, videoKeys.get(body.model))
      if (body.model === 'wan-2.7' && body.images) {
        assert.deepEqual(body.images, [{ asset_id: 'ref-id', role: 'first_frame' }])
        assert(!('ratio' in body))
      }
      assert(request.headers.has('Idempotency-Key'))
      assert(!('content' in body))
      if (body.prompt === 'Busy') return Response.json({ error: {
        code: 'video_generation_concurrency_limited', message: 'Private details ' + key,
      } }, { status: 429 })
      if (body.prompt === 'Limited') return Response.json({ error: 'video_concurrency_limit_exceeded' }, { status: 429 })
      if (body.prompt === 'Invalid') return new Response(key, { status: 400 })
      assert.equal(body.prompt, 'Example')
      return Response.json({ task_id: body.model === 'wan-2.7' ? (body.images ? 'wan-job' : 'wan-text') : body.model, status: 'queued' }, { status: 202 })
    }
    assert(url.startsWith(video + '/'))
    const task = url.slice(video.length + 1).replace(/\/content$/, '')
    assert.equal(key, videoKeys.get(task.startsWith('wan-') ? 'wan-2.7' : task))
    assert(!request.headers.has('Idempotency-Key'))
    if (url.endsWith('/content')) return new Response(mp4)
    return Response.json({ status: 'succeeded' })
  })
  const list = await mediaProviders(ctx, seed)
  const images = list.find(p => p.id === api.id)!
  assert.deepEqual(new Set(images.models.map(m => m.id)), new Set(['nano-banana-3', 'magi-2', 'wan-2.7', ...seedream]))
  const later = Date.now() + 86_400_000
  const clock = t.mock.method(Date, 'now', () => later)
  try {
    const next = (await mediaProviders(ctx, seed)).find(p => p.id === api.id)
    assert.deepEqual(next, images)
    assert.equal(listings, 3)
    assert.equal(mediaListings, 2)
  } finally { clock.mock.restore() }
  assert(images.models.every(m => m.accounts?.length === 1 && m.accounts[0]!.account === direct.id))
  const videos = list.find(p => p.id === oauth.id)!
  const signed = seed.provider('open-design')!.media!.flatMap(e => e.models)
  const matched = signed.find(m => m.id === 'happywan')!
  assert.equal(videos.models.find(m => m.id === matched.id)?.billing, matched.billing)
  const originalBilling = matched.billing
  matched.billing = 'plan'
  const updated = (await mediaProviders(ctx, seed)).find(p => p.id === oauth.id)!
  assert.equal(updated.models.find(m => m.id === matched.id)?.billing, 'plan')
  matched.billing = originalBilling
  assert.equal(videos.models.length, 1)
  assert.equal(videos.models[0]?.accounts?.[0]?.account, account.id)
  assert(!JSON.stringify(list).includes('design-runtime'))
  const selection: Record<string, boolean> = {}
  const run = mediaSkills(ctx, seed, () => catalogMedia(seed, selection)).find(s => s.name === 'media_run')!
  assert(!await run.available!())
  for (const model of [...images.models, ...videos.models]) selection[model.key] = false
  const { routes } = await run.help({}, 'unavailable') as { routes: { id: string; model: string; output: string }[] }
  assert.equal(routes.length, 4+seedream.length)
  const wan = routes.find(r => r.model === 'wan-2.7')!
  assert.equal(Reflect.get(wan, 'optionalFile').role, 'first_frame')
  assert.deepEqual(Reflect.get(wan, 'options').duration, [5, 4])
  const frame = { id: wan.id, prompt: 'Example', output: 'video.mp4', file: 'image.png' }
  await assert.rejects(run.run({ ...frame, options: { ratio: '16:9' } }, exec, noop), /ratio/)
  await assert.rejects(run.run({ ...frame, options: { duration: 6 } }, exec, noop), /duration/)
  await assert.rejects(run.run({ ...frame, id: routes.find(r => r.model === 'magi-2')!.id }, exec, noop), /arguments/)
  const image = routes.find(r => r.model === 'nano-banana-3')!
  assert.deepEqual(Reflect.get(image, 'editProfiles'), { '4K': ['1:1'] })
  assert.equal(Reflect.get(image, 'options').headers, undefined)
  const args = { prompt: 'Example', id: image.id, output: 'image.png' }
  await assert.rejects(run.run({ ...args, options: { resolution: '16K' } }, exec, noop))
  await assert.rejects(run.run({ ...args, options: { resolution: '4K', aspect_ratio: '16:9' } }, exec, noop))
  await assert.rejects(run.run({ ...args, file: 'ref.png', options: { resolution: '1K' } }, exec, noop))
  await assert.rejects(run.run({ ...args, task_id: 'img' }, exec, noop))
  assert.equal(uploads, 0)
  assert.equal(posts, 0)
  await run.run({ ...args, options: { resolution: '4K' } }, exec, noop)
  assert.deepEqual(await readFile(join(home, args.output)), png)
  await run.run({ ...args, file: args.output, output: 'edited.png', options: { thinking_level: 'high' } }, exec, noop)
  assert.deepEqual(await readFile(join(home, 'edited.png')), png)
  await run.run({ id: image.id, output: 'recovered.png', task_id: 'img' }, exec, noop)
  assert.deepEqual(await readFile(join(home, 'recovered.png')), png)
  await assert.rejects(run.run({ id: image.id, output: 'wrong.png', task_id: 'another-model' }, exec, noop), /mismatch/)
  await assert.rejects(run.run({ id: image.id, output: 'retry.png', task_id: 'network-error' }, exec, noop), err => {
    assert(err instanceof Error)
    assert.match(err.message, /task_id network-error/)
    assert.doesNotMatch(err.message, /design-api/)
    return true
  })
  await assert.rejects(run.run({ id: image.id, output: 'invalid.png', task_id: '../bad' }, exec, noop))
  assert.equal(uploads, 1)
  await Promise.all(routes.filter(r => r.output === 'mp4').map(async route => {
    const output = route.model + '.mp4'
    await run.run({ id: route.id, prompt: 'Example', output, ...(route.id === wan.id && { file: args.output }) }, exec, noop)
    assert.deepEqual(await readFile(join(home, output)), mp4)
  }))
  assert.equal(uploads, 2)
  assert.equal(posts, 5)
  assert.equal(listings, 3)
  await Promise.all([
    run.run({ id:wan.id,prompt:'Example',output:'text.mp4' },exec,noop),
    ...seedream.map(model=>run.run({id:routes.find(r=>r.model===model)!.id,prompt:'Example',output:model+'.png',
      options:{resolution:'4K'}},exec,noop)),
  ])
  const charged = await rows()
  const find = (model:string,mode?:string)=>charged.find(r=>r.model===model && r.media?.mode===mode)
  assert.equal(find('wan-2.7','i2v')?.cost,3/7)
  assert.equal(find('wan-2.7','t2v')?.cost,3/7)
  assert.equal(find('magi-2','realtime')?.cost,.4)
  assert.equal(find('happywan')?.media?.amounts.inputSeconds,0)
  assert.equal(find('happywan')?.cost,1.5/7)
  assert.equal(find('seedream-5.5')?.media?.pixels,1)
  assert.equal(find('seedream-5.5')?.cost,.13/7)
  assert.equal(find('seedream-5.0-pro')?.media?.layers,false)
  assert.equal(find('seedream-5.0-pro')?.cost,.3/7)
  const happywan = routes.find(r => r.model === 'happywan')!
  for (const [prompt, status] of [['Busy', 429], ['Limited', 429], ['Invalid', 400]] as const) {
    const before: number = posts
    await assert.rejects(run.run({ id: happywan.id, prompt, output: 'rejected.mp4' }, exec, noop), err => {
      assert(err instanceof Error)
      assert.match(err.message, new RegExp('submission.*HTTP ' + status))
      if (status === 429) assert.match(err.message, prompt === 'Busy' ? /video_generation_concurrency_limited/ : /video_concurrency_limit_exceeded/)
      assert.doesNotMatch(err.message, /design-runtime|Private details/)
      return true
    })
    assert.equal(posts, before + 1)
  }
  const acceptedOrRejected = posts
  await remove(ctx.credentials, direct.id)
  await assert.rejects(run.run({ ...args, output: 'removed.png' }, exec, noop))
  assert.equal(posts, acceptedOrRejected)
})
