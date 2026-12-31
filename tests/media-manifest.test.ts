import assert from 'node:assert/strict'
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
    if (model.operation === 'transcribe') return Response.json({ output: { text: 'ok' } })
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
  flags[image.key] = true
  await assert.rejects(run.run(params, exec, noop), /unavailable or disabled/)
})

test('Token Rhythm keeps chat, sync images and asynchronous video separate for one managed credential', async t => {
  const { ctx, exec, home } = await fixture(t)
  const seed = seedCatalog()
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

test('OpenDesign lists media per credential and uses only explicitly selected, signed capabilities', async t => {
  const { ctx, exec, home } = await fixture(t)
  const seed = seedCatalog()
  const api = sources(ctx, seed).find(s => s.id === 'open-design')!
  const oauth = sources(ctx, seed).find(s => s.id === 'open-design-account')!
  const direct = await add(ctx.credentials, api.id, api.binding, 'Direct', { type: 'api_key', key: 'design-api' })
  await add(ctx.credentials, api.id, api.binding, 'Other', { type: 'api_key', key: 'design-limited' })
  const account = await add(ctx.credentials, oauth.id, oauth.binding, 'Account', { type: 'oauth', access: 'design-runtime',
    refresh: '', expires: Number.MAX_SAFE_INTEGER, controlKey: 'never-forward' })
  const png = Buffer.from('89504e470d0a1a0a', 'hex')
  const mp4 = Buffer.from('000000186674797069736f6d', 'hex')
  let listings = 0
  let mediaListings = 0
  let posts = 0
  const base = 'https://amr-link.open-design.ai/'
  const video = base + 'api/v3/contents/generations/tasks'
  const magi = 'https://amr-api.open-design.ai/api/v1/media/videos/tasks'
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const request = new Request(url, init)
    const key = request.headers.get('authorization')
    assert(!key?.includes('never-forward'))
    if (url === base + 'api/v1/media/models') {
      mediaListings++
      return Response.json({ models: [] })
    }
    if (url === base + 'v1/models') {
      listings++
      assert.equal(request.method, 'GET')
      assert.equal(request.redirect, 'error')
      return Response.json({ data: key === 'Bearer design-api'
        ? [{ id: 'nano-banana-3', kind: 'image', enabled: true }, { id: 'magi-2', kind: 'video', enabled: true },
          { id: 'unknown', kind: 'image', enabled: true }, { id: 'seedream-5.5', kind: 'image', enabled: false }]
        : key === 'Bearer design-runtime' ? [{ id: 'happywan', kind: 'video', enabled: true }]
          : [{ id: 'nano-banana-3', kind: 'chat', enabled: true }] })
    }
    assert.equal(key, url.startsWith(video) ? 'Bearer design-runtime' : 'Bearer design-api')
    if (request.method === 'POST') {
      posts++
      const body = await request.json()
      if (url === base + 'v1/images/generations') {
        assert.equal(body.size, '4K')
        assert.equal(body.aspect_ratio, '1:1')
        return Response.json({ data: [{ b64_json: png.toString('base64') }] })
      }
      if (url === magi) {
        assert(request.headers.has('Idempotency-Key'))
        assert.equal(body.prompt, 'Example')
        return Response.json({ task_id: 'job' })
      }
      assert.equal(url, video)
      if (body.content[0].text === 'Busy') return Response.json({ error: {
        code: 'video_generation_concurrency_limited', message: 'Private details ' + key,
      } }, { status: 429 })
      if (body.content[0].text === 'Invalid') return new Response(key, { status: 400 })
      assert.equal(body.content[0].text, 'Example')
      return Response.json({ id: 'job' })
    }
    assert([video, magi].some(path => url === path + '/job' || url === path + '/job/content'))
    if (url.endsWith('/content')) return new Response(mp4)
    return Response.json({ status: 'succeeded' })
  })
  const list = await mediaProviders(ctx, seed)
  const images = list.find(p => p.id === api.id)!
  assert.deepEqual(new Set(images.models.map(m => m.id)), new Set(['nano-banana-3', 'magi-2']))
  assert(images.models.every(m => m.accounts?.length === 1 && m.accounts[0]!.account === direct.id))
  const later = Date.now() + 86_400_000
  const clock = t.mock.method(Date, 'now', () => later)
  try {
    const next = (await mediaProviders(ctx, seed)).find(p => p.id === api.id)
    assert.deepEqual(next, images)
    assert.equal(listings, 3)
    assert.equal(mediaListings, 2)
  } finally { clock.mock.restore() }
  const videos = list.find(p => p.id === oauth.id)!
  assert.equal(videos.models.length, 1)
  assert.equal(videos.models[0]?.accounts?.[0]?.account, account.id)
  assert(!JSON.stringify(list).includes('design-runtime'))
  const selection: Record<string, boolean> = {}
  const run = mediaSkills(ctx, seed, () => catalogMedia(seed, selection)).find(s => s.name === 'media_run')!
  assert(!await run.available!())
  for (const model of [...images.models, ...videos.models]) selection[model.key] = false
  const { routes } = await run.help({}, 'unavailable') as { routes: { id: string; model: string; output: string }[] }
  assert.equal(routes.length, 3)
  const image = routes.find(r => r.model === 'nano-banana-3')!
  const args = { prompt: 'Example', id: image.id, output: 'image.png' }
  await assert.rejects(run.run({ ...args, options: { resolution: '16K' } }, exec, noop))
  assert.equal(posts, 0)
  await run.run({ ...args, options: { resolution: '4K' } }, exec, noop)
  assert.deepEqual(await readFile(join(home, args.output)), png)
  await Promise.all(routes.filter(r => r.output === 'mp4').map(async route => {
    const output = route.model + '.mp4'
    await run.run({ id: route.id, prompt: 'Example', output }, exec, noop)
    assert.deepEqual(await readFile(join(home, output)), mp4)
  }))
  assert.equal(posts, 3)
  assert.equal(listings, 3)
  const happywan = routes.find(r => r.model === 'happywan')!
  for (const [prompt, status] of [['Busy', 429], ['Invalid', 400]] as const) {
    const before: number = posts
    await assert.rejects(run.run({ id: happywan.id, prompt, output: 'rejected.mp4' }, exec, noop), err => {
      assert(err instanceof Error)
      assert.match(err.message, new RegExp('submission.*HTTP ' + status))
      if (status === 429) assert.match(err.message, /video_generation_concurrency_limited/)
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
