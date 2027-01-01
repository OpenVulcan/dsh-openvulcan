import { strict as assert } from 'node:assert'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm/types'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { catalogMedia, mediaProviders } from '../packages/media/catalog.ts'
import { mediaList } from '../packages/media/list.ts'
import { nativeMediaDefaults } from '../packages/media/selection.ts'
import { seedCatalog } from './seed-catalog.ts'
import { imageExtension } from '../packages/media/index.ts'
import type { ImageModel, Provider } from '../packages/model-catalog/runtime.ts'
import { section } from '../packages/core/catalog.ts'
import { portraitService } from '../packages/media/portraits.ts'
import { PortraitOutput, hasOpenAIKey, imageFiles, openAIKey } from '../packages/media/access.ts'
import { openAIAccountKey, openAIAccounts } from '../packages/media/openai.ts'
import { sources } from '../packages/accounts/native.ts'
import { add } from '../packages/accounts/store.ts'

function native(profile: object, row = false) {
  const route: LlmConfigurableProvider = {
    provider: 'openai', displayName: 'OpenAI', settingsNs: 'native', declared: false,
    settingsPath: row ? [] : ['providers', 'openai'], defaultBaseURL: 'https://api.openai.com/v1',
    nativeAuth: { env: ['OPENAI_API_KEY'], oauth: true },
  }
  const routes = [route]
  const records = new Map<string, { kind: 'api-key' | 'grant'; key?: string }>()
  const refs = new Map([['OPENAI_API_KEY', 'ambient']])
  const reads: string[] = []
  const ctx = {
    get: () => undefined,
    llm: { listConfigurableProviders: () => routes },
    settings: { describe: () => [{ ns: route.settingsNs, value: row ? profile : { providers: { openai: profile } } }] },
    credentials: {
      listRecords: async () => [...records.keys()].map(key => ({ key })),
      describeRecord: (id: string) => ({ configured: records.has(id), kind: records.get(id)?.kind }),
      describe: (name: string) => ({ configured: refs.has(name) }),
      readRecord(id: string) { reads.push(id); return records.get(id) },
      resolve(name: string) { reads.push(name); return { value: refs.get(name) } },
    },
  } as unknown as Context
  return { ctx, route, routes, records, refs, reads }
}

test('OpenAI image and transcription discover independent model accounts and respect the chosen identity', async t => {
  const profile: Record<string, string> = {}
  const { ctx, records, refs } = native(profile)
  const catalog = seedCatalog()
  const enabled: Record<string, boolean> = { openai: false }
  const choices: Record<string, string> = {}
  const control = { modelAccounts: { get: () => enabled }, mediaAccountChoices: { get: () => choices },
    mediaPreferences: { get: () => ({}) }, additionalModels: { get: () => ({}) } }
  Object.assign(ctx, { get: (id: string) => id === 'openvulcanControl' ? control : undefined })
  Object.assign(ctx.credentials, { async modifyRecord(id: string, fn: Function) {
    records.set(id, await fn(records.get(id)))
  } })
  refs.clear()
  const source = sources(ctx, catalog).find(s => s.id === 'openai')!
  assert(source.maintained)
  const extra = await add(ctx.credentials, 'openai', source.binding, 'Studio', { type: 'api_key', key: 'test-extra' })
  const found = (await mediaProviders(ctx, catalog)).find(p => p.id === 'openai')!.models
  const image = found.find(m => m.actions.includes('generate'))!
  const voice = found.find(m => m.operation === 'transcribe')!
  assert.deepEqual(image.accounts, [{ account: extra.id, label: 'Studio' }])
  assert.deepEqual(voice.accounts, image.accounts)
  assert.equal(await openAIAccountKey(ctx, extra.id), 'test-extra')
  refs.set('OPENAI_API_KEY', 'native')
  enabled.openai = true
  assert.equal((await openAIAccounts(ctx)).length, 2)
  const tool = imageExtension(ctx, catalog, () => ({ [image.key]: true }))
  const params = { provider: 'openai', model: image.id, action: 'generate', prompt: 'demo', output: 'result.png' }
  const run = (account?: string) => tool.run({ ...params, account }, {} as ToolRunContext, () => {})
  await assert.rejects(run(), /Select one/)
  choices[image.key] = extra.id
  const help = await tool.help({ provider: 'openai', model: image.id }, 'full-access') as { models: { accounts: unknown }[] }
  assert.deepEqual(help.models.find(m => m.accounts)?.accounts, image.accounts)
  assert(!JSON.stringify(help).includes('test-extra'))
  await assert.rejects(run('openai'), /Select one/)
  const files = await workspace(t)
  Object.assign(ctx, { fs: files.ctx.fs, workingDirectory: files.ctx.workingDirectory, sandboxPolicy: files.ctx.sandboxPolicy })
  const requests: Request[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    requests.push(new Request(url, init))
    return Response.json({ data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }] })
  })
  await tool.run(params, files.exec, () => {})
  const request = requests.at(-1)!
  assert.equal(request.headers.get('authorization'), 'Bearer test-extra')
  assert(!('account' in await request.json()))
  assert.equal(requests.length, 1)
  enabled[extra.id] = false
  assert.equal(await tool.available(), false)
  await assert.rejects(openAIAccountKey(ctx, extra.id))
  enabled[extra.id] = true
  profile.baseURL = 'https://example.invalid'
  assert.deepEqual(await openAIAccounts(ctx), [])
  await assert.rejects(openAIAccountKey(ctx, extra.id))
})

test('signed media needs AI opt-in while native choices remain available and identify the provider', () => {
  const catalog = seedCatalog()
  assert.deepEqual(catalogMedia(catalog), {})
  const all = catalogMedia(catalog, 'native')
  const audio = 'stepfun-plan-cn/media/audio_read/stepaudio-2.5-chat'
  const search = Object.keys(all).find(key => key.startsWith('tavily/media/search/'))
  assert(search && all[audio])
  const filtered = catalogMedia(catalog, { [audio]: false, 'retired/images/test': false })
  assert.deepEqual(filtered, { [audio]: true })
  assert.deepEqual(catalogMedia(catalog, { [audio]: true }, { audio_read: audio }), {})
  const defaults = nativeMediaDefaults([
    { ns: 'web', value: { searchProvider: 'openvulcan/tavily/search/find/a', fetchProvider: 'http' } },
    { ns: 'speech-to-text', value: { defaultProvider: 'openvulcan/openai/transcribe/asr' } },
  ], 'openvulcan/stepfun-plan-cn/speech/tts/account')
  assert.equal(defaults.search, 'tavily/media/search/find')
  assert.equal(defaults.fetch, undefined)
  assert.equal(defaults.transcribe, 'openai/media/transcribe/asr')
  assert.equal(defaults.speech, 'stepfun-plan-cn/media/speech/tts')
})

test('media_list reads current selected models and the default without reading keys or running an operation', async () => {
  const { ctx, reads } = native({})
  const catalog = seedCatalog()
  const control = {
    modelAccounts: { get: () => accounts }, additionalModels: { get: () => ({}) },
    mediaPreferences: { get: () => defaults }, mediaExcluded: { get: () => excluded },
  }
  const accounts: Record<string, boolean> = {}
  const defaults: Record<string, string> = {}
  const excluded: Record<string, boolean> = {}
  Object.assign(ctx, { openvulcanControl: control, get: (id: string) => id === 'openvulcanControl' ? control : undefined })
  const available = () => mediaProviders(ctx, catalog)
  const images = (await available()).flatMap(p => p.models).filter(m => m.actions.includes('generate'))
  assert(images.length > 1)
  const chosen = images.find(m => m.actions.includes('edit'))!
  defaults.image_gen = chosen.key
  const tool = mediaList(ctx, available, () => false)
  const list = async () => (await tool.help({ action: 'image_gen' }, 'unavailable') as {
    models: { model: string; default: boolean; tool: string }[] }).models
  const rows = await list()
  assert.equal(rows.length, 1)
  const extra = images.find(m => m.key !== chosen.key)!
  excluded[extra.key] = false
  assert.equal((await list()).length, 2)
  assert.deepEqual(rows.filter(m => m.default).map(m => m.model), [chosen.id])
  assert(rows.every(m => m.tool === 'image_gen'))
  excluded[chosen.key] = true
  assert((await list()).every(m => m.model !== chosen.id && !m.default))
  accounts.openai = false
  assert.deepEqual(await list(), [])
  await assert.rejects(openAIKey(ctx))
  await assert.rejects(tool.help({ action: 'unknown' }, 'unavailable'))
  assert.deepEqual(reads, [])
})

test('management, skill, help and paid execution honor credentials, allowlists and catalog changes', async () => {
  const { ctx, refs, reads } = native({})
  const first: ImageModel = { id: 'gpt-image-test', name: 'Demo', actions: ['generate'], formats: ['png'],
    maxImages: 0, quality: ['auto'], markup: false, mask: false }
  const models = [first]
  const source: Provider = { schemaVersion: 1, name: 'OpenAI', provider: 'openai', version: '1.0.0', tool: { min: 2 },
    entries: [], images: { protocol: 'openai-images.v1', binding: { kind: 'native', providerId: 'openai' }, models } }
  const catalog = { info: () => ({ version: '', toolVersion: 1, providers: [] }), provider: () => source }
  const flags: Record<string, boolean> = {}
  const tool = imageExtension(ctx, catalog, () => flags)
  const candidates = await mediaProviders(ctx, catalog)
  const key = candidates.flatMap(item => item.models).find(model => model.id === first.id)?.key
  assert(key)
  assert.equal(await tool.available(), false)
  flags[key] = true
  assert.equal(await tool.available(), true)
  const added = { ...first, id: 'gpt-image-new' }
  models.push(added)
  const help = await tool.help({}, 'full-access') as { models: { model: string }[] }
  assert.deepEqual(help.models.map(row => row.model), [first.id])
  await assert.rejects(tool.help({ model: added.id }, 'full-access'))
  const params = { action: 'generate', prompt: 'x', output: 'out.png', model: first.id }
  assert(tool.preview!(params))
  assert.throws(() => tool.preview!({ ...params, model: added.id }))
  refs.clear()
  assert.deepEqual(await mediaProviders(ctx, catalog), [])
  assert.equal(await tool.available(), false)
  refs.set('OPENAI_API_KEY', 'ambient')
  flags[key] = false
  assert.equal(await tool.available(), false)
  assert.throws(() => tool.preview!(params))
  await assert.rejects(tool.run(params, {} as ToolRunContext, () => {}), /Unknown image model/)
  flags[key] = true
  models.splice(models.indexOf(first), 1)
  assert.equal(await tool.available(), false)
  assert.deepEqual(reads, [])
})

test('explicit references never fall back to stored or ambient accounts, and discovery never reads a key', async () => {
  for (const row of [false, true]) {
    const { ctx, records, refs, reads } = native({ apiKeyEnv: 'CUSTOM_KEY' }, row)
    records.set('llm-pi-ai/openai', { kind: 'api-key', key: 'stored' })
    assert.equal(await hasOpenAIKey(ctx), false)
    refs.set('CUSTOM_KEY', '  project  ')
    assert.equal(await hasOpenAIKey(ctx), true)
    assert.deepEqual(reads, [])
    assert.equal(await openAIKey(ctx), 'project')
    refs.delete('CUSTOM_KEY')
    await assert.rejects(openAIKey(ctx))
    assert.deepEqual(reads, ['CUSTOM_KEY', 'CUSTOM_KEY'])
  }
})

test('native stored keys take precedence, but an OAuth grant prevents ambient discovery', async () => {
  const { ctx, records, reads } = native({})
  const id = 'llm-pi-ai/openai'
  records.set(id, { kind: 'grant' })
  assert.equal(await hasOpenAIKey(ctx), false)
  assert.deepEqual(reads, [])
  await assert.rejects(openAIKey(ctx))
  records.set(id, { kind: 'api-key', key: 'stored' })
  assert.equal(await hasOpenAIKey(ctx), true)
  assert.equal(await openAIKey(ctx), 'stored')
  assert.deepEqual(reads, [id, id])
  records.delete(id)
  assert.equal(await openAIKey(ctx), 'ambient')
})

test('reject ambiguous and modified routes before credential reads and suppress private diagnostics', async () => {
  const duplicate = native({})
  duplicate.routes.push(duplicate.route)
  const codex = native({})
  codex.route.provider = 'openai-codex'
  for (const { ctx, reads } of [duplicate, codex, native({ baseURL: 'https://example.invalid' }),
    native({ headers: { authorization: 'override' } }), native({ apiKeyEnv: 'invalid ref' })]) {
    assert.equal(await hasOpenAIKey(ctx), false)
    await assert.rejects(openAIKey(ctx))
    assert.deepEqual(reads, [])
  }
  const { ctx } = native({})
  ctx.credentials.resolve = async () => { throw new Error('private-marker') }
  await assert.rejects(openAIKey(ctx), error => !String(error).includes('private-marker'))
})

async function workspace(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-media-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const fs = new LocalFileSystem(new Context(), { cwd: tmpdir(), diffBasisMaxBytes: 1024 })
  const state = { active: false, mode: 'workspace-write' }
  const ctx = {
    fs, workingDirectory: { ensure: async () => cwd },
    get: (key: string) => key === 'planMode' ? { get: () => state } : undefined,
    sandboxPolicy: { resolve: () => ({ mode: state.mode, workspaceRoot: cwd }) },
  } as unknown as Context
  const controller = new AbortController()
  const exec = { signal: controller.signal, agent: { session: {} } } as ToolRunContext
  return { cwd, ctx, exec, controller, state }
}

test('local byte I/O uses the session cwd, honors byte limits and never overwrites', async t => {
  const { cwd, ctx, exec } = await workspace(t)
  const bytes = Uint8Array.of(0, 1, 255)
  const files = await imageFiles(ctx, exec, 'out/result.png')
  await files.write(bytes)
  assert.deepEqual([...await files.read('./out/result.png', bytes.length)], [...bytes])
  await assert.rejects(files.read('out/result.png', bytes.length - 1))
  await assert.rejects(imageFiles(ctx, exec, 'out/result.png'))
  const pending = await imageFiles(ctx, exec, 'pending.png')
  await writeFile(join(cwd, 'pending.png'), 'other')
  await assert.rejects(pending.write(bytes))
  assert.equal(await readFile(join(cwd, 'pending.png'), 'utf8'), 'other')
})

test('media publication never overwrites a file created after the last path check', async t => {
  const { cwd, ctx, exec } = await workspace(t)
  const files = await imageFiles(ctx, exec, 'race.png')
  const path = join(cwd, 'race.png')
  const write = ctx.fs.writeBytes.bind(ctx.fs)
  let writes = 0
  ctx.fs.writeBytes = async (...args) => {
    writes++
    await writeFile(path, 'concurrent', { flag: 'wx' })
    return write(...args)
  }
  await assert.rejects(files.write(Uint8Array.of(1)))
  assert.equal(writes, 1)
  assert.equal(await readFile(path, 'utf8'), 'concurrent')
})

test('block path traversal, absolute paths, and symlinks before reading or writing', async t => {
  const { cwd, ctx, exec } = await workspace(t)
  await mkdir(join(cwd, 'src'))
  await writeFile(join(cwd, 'src', 'source.png'), 'data')
  await symlink(join(cwd, 'src'), join(cwd, 'link'), 'junction')
  const files = await imageFiles(ctx, exec, 'allowed.png')
  for (const path of ['../escape.png', 'src/../../escape', 'C:relative', 'src/..', '~/file', './~/file',
    'src/source.png:ads', 'con.png',
    join(cwd, 'src', 'source.png'), 'link/source.png']) {
    await assert.rejects(files.read(path, 8))
    await assert.rejects(imageFiles(ctx, exec, path))
  }
  await assert.rejects(imageFiles(ctx, exec, 'link/new.png'))
  const pending = await imageFiles(ctx, exec, 'future/new.png')
  await symlink(join(cwd, 'src'), join(cwd, 'future'), 'junction')
  await assert.rejects(pending.write(Uint8Array.of(1)))
})

test('discard input bytes if a file changes before upload', async t => {
  const { cwd, ctx, exec } = await workspace(t)
  const files = await imageFiles(ctx, exec, 'result.png')
  const path = join(cwd, 'input.png')
  await writeFile(path, 'first')
  const read = ctx.fs.readBytes.bind(ctx.fs)
  ctx.fs.readBytes = async (...args) => {
    const bytes = await read(...args)
    await writeFile(path, 'changed')
    return bytes
  }
  await assert.rejects(files.read('input.png', 64))
})

test('sandbox, cancellation, planning and host selection guard image operations', async t => {
  const { ctx, exec, state, controller } = await workspace(t)
  const files = await imageFiles(ctx, exec, 'result.png')
  const run = () => imageFiles(ctx, exec, 'result.png')
  await assert.rejects(imageFiles(ctx, { ...exec, host: { id: 'remote' } } as ToolRunContext, 'result.png'))
  state.mode = 'read-only'
  await assert.rejects(run())
  await assert.rejects(files.write(Uint8Array.of(1)))
  state.mode = 'workspace-write'
  state.active = true
  await assert.rejects(run())
  state.active = false
  controller.abort()
  await assert.rejects(run())
})

test('portrait design honors enabled generators, pinned accounts and metering without a session filesystem', async t => {
  const { ctx, reads } = native({})
  const entries = ctx.settings.describe({ redactSecrets: true })
  Object.assign(ctx.settings, { describe: () => [...entries, { ns: section, value: {} }] })
  const catalog = seedCatalog()
  const excluded: Record<string, boolean> = {}
  const choices: Record<string, string> = {}
  const control = {
    modelAccounts: { get: () => ({}) }, additionalModels: { get: () => ({}) },
    mediaAccountChoices: { get: () => choices }, mediaPreferences: { get: () => ({}) }, mediaExcluded: { get: () => excluded },
  }
  const usage: unknown[] = []
  Object.assign(ctx, { openvulcanControl: control, get: (key: string) => key === 'openvulcanControl' ? control :
    key === 'openvulcanMediaUsage' ? (event: unknown) => usage.push(event) : undefined })
  const providers = () => mediaProviders(ctx, catalog)
  const flags = () => catalogMedia(catalog, excluded)
  const service = portraitService(ctx, catalog, flags, providers, imageExtension(ctx, catalog, flags))
  const models = (await providers()).flatMap(row => row.models)
  const image = models.find(m => m.actions.includes('generate') && m.formats.includes('png'))!
  const voice = models.find(m => m.operation === 'transcribe')!
  excluded[voice.key] = false
  assert.deepEqual(await service.list(), [])
  excluded[image.key] = false
  const targets = await service.list()
  assert.equal(targets.length, 1)
  assert.deepEqual(reads, [])
  const run = () => service.generate(targets[0]!.id, 'probe', new AbortController().signal, () => {}, 'botAgent')
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [{ b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' }],
    usage: { input_tokens: 4, output_tokens: 1, total_tokens: 5 },
  }))
  choices[image.key] = 'removed-account'
  await assert.rejects(run, /unavailable/)
  delete choices[image.key]
  excluded[image.key] = true
  await assert.rejects(run, /unavailable/)
  assert.equal(fetch.mock.callCount(), 0)
  excluded[image.key] = false
  assert.match(await run(), /^data:image\/(png|webp|jpeg);base64,/)
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(usage.length, 1)
  assert.equal((usage[0] as { botKind: string }).botKind, 'botAgent')
})

test('in-memory portrait sink rejects reference files, duplicate writes and untrusted tool contexts', async () => {
  const { ctx } = native({})
  const signal = new AbortController().signal
  const sink = new PortraitOutput(signal, 'botMain')
  const files = await imageFiles(ctx, sink, 'portrait.png')
  await assert.rejects(files.read('ordinary-file', 50))
  await files.write(Uint8Array.of(1))
  await assert.rejects(files.write(Uint8Array.of(2)))
  assert.deepEqual(sink.bytes(), Uint8Array.of(1))
  await assert.rejects(imageFiles(ctx, { signal, write: () => {} } as unknown as ToolRunContext), /local agent/)
})
