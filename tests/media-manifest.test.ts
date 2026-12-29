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
import { add, remove } from '../packages/accounts/store.ts'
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
