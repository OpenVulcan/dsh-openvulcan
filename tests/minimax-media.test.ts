import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { seedCatalog } from './seed-catalog.ts'
import dns from 'node:dns/promises'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import { Readable } from 'node:stream'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebRuntime } from '@deepseek-ai/dsh-web'
import TextToSpeech from '@deepseek-ai/dsh-text-to-speech'
import { installNativeExtensions, nativeExtensionId } from '../packages/extensions/index.ts'
import { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm'
import { publishModels } from '../packages/harness/publication.ts'
import { credentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Provider } from '../packages/model-catalog/runtime.ts'
import { sources } from '../packages/accounts/native.ts'
import { add, remove } from '../packages/accounts/store.ts'
import {
  miniMaxAvailableAccounts, miniMaxCredential, miniMaxExtension, miniMaxSpeech,
  mediaKey, boundedBody, downloadMedia, miniMaxSubscription
} from '../packages/media/minimax.ts'
import { catalogMedia, mediaProviders } from '../packages/media/catalog.ts'
import { imageExtension } from '../packages/media/index.ts'

function configured() {
  const records = new Map<string, CredentialRecord>()
  const env = new Map([['MINIMAX_CN_API_KEY', 'sk-cp-cn-fixture'], ['MINIMAX_API_KEY', 'global-key']])
  const profile: Record<string, unknown> = {}
  const ctx = {
    get: () => undefined,
    llm: {
      listConfigurableProviders: () => [
        {
          provider: 'minimax-cn', displayName: 'MiniMax China', settingsNs: 'native', declared: false,
          settingsPath: ['providers', 'minimax-cn'], defaultBaseURL: 'https://api.minimaxi.com/anthropic',
          nativeAuth: { env: ['MINIMAX_CN_API_KEY'] }
        },
        {
          provider: 'minimax', displayName: 'MiniMax International', settingsNs: 'native', declared: false,
          settingsPath: ['providers', 'minimax'], defaultBaseURL: 'https://api.minimax.io/anthropic',
          nativeAuth: { env: ['MINIMAX_API_KEY'] }
        },
      ]
    },
    settings: { describe: () => [{ ns: 'native', value: { providers: { 'minimax-cn': profile, minimax: {} } } }] },
    credentials: {
      describeRecord: async (key: string) => ({ configured: records.has(key), kind: records.get(key)?.kind }),
      describe: async (key: string) => ({ configured: env.has(key) }),
      readRecord: async (key: string) => records.get(key),
      resolve: async (key: string) => env.has(key) ? { value: env.get(key) } : undefined,
      listRecords: async () => [...records.keys()].map(key => ({ key })),
      modifyRecord: async (key: string, fn: (old: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
        const next = await fn(records.get(key))
        if (next) records.set(key, next)
        else records.delete(key)
        return next
      },
      deleteRecord: async (key: string) => { records.delete(key) },
    },
  } as unknown as Context
  return { ctx, records, env, profile }
}

const source: Provider = {
  schemaVersion: 1, provider: 'minimax', name: 'MiniMax', version: '1.0.0',
  tool: { min: 6 }, entries: [], media: [
    {
      providerId: 'minimax-cn', models: [
        { id: 'coding-plan-vlm', name: 'Vision', action: 'vision', billing: 'plan' },
        { id: 'image-01', name: 'Image', action: 'image_gen', billing: 'api' },
        { id: 'MiniMax-Hailuo-2.3', name: 'Video', action: 'video_gen', billing: 'api' },
        { id: 'speech-2.8-hd', name: 'Speech', action: 'speech', billing: 'api' },
      ]
    },
  ]
}

test('media accounts keep regions and credential precedence isolated and reject ambiguous aliases', async () => {
  const { ctx, records, profile } = configured()
  assert.equal((await miniMaxCredential(ctx, 'minimax-cn')).key, 'sk-cp-cn-fixture')
  assert.equal((await miniMaxCredential(ctx, 'minimax')).key, 'global-key')
  records.set(credentialKey('llm-pi-ai', 'minimax-cn'), { kind: 'api-key', key: 'stored-cn' })
  assert.equal((await miniMaxCredential(ctx, 'minimax-cn')).key, 'stored-cn')
  const source = sources(ctx).find(s => s.id === 'minimax-cn')!
  const account = await add(ctx.credentials, source.id, source.binding, 'Second', { type: 'api_key', key: 'alias-cn' })
  assert.equal((await miniMaxAvailableAccounts(ctx, 'minimax-cn')).length, 2)
  await assert.rejects(miniMaxCredential(ctx, 'minimax-cn'))
  assert.equal((await miniMaxCredential(ctx, 'minimax-cn', account.id)).key, 'alias-cn')
  await assert.rejects(miniMaxCredential(ctx, 'minimax', account.id))
  await remove(ctx.credentials, account.id)
  await assert.rejects(miniMaxCredential(ctx, 'minimax-cn', account.id))
  profile.baseURL = 'https://private.invalid/anthropic'
  await assert.rejects(miniMaxCredential(ctx, 'minimax-cn'))
})

test('media catalog lists configured candidates while skills expose only enabled models', async () => {
  const { ctx, env } = configured()
  const flags: Record<string, boolean> = {}
  const catalog = { info: () => ({ version: '', toolVersion: 1, providers: [] }), provider: (id: string) => id === 'minimax' ? source : undefined }
  const tool = miniMaxExtension(ctx, catalog, () => flags, 'vision')
  const cards = await mediaProviders(ctx, catalog)
  assert.equal(cards.length, 1)
  assert.equal(cards[0]?.models.length, 4)
  assert.equal(await tool.available(), false)
  flags[mediaKey('minimax-cn', source.media![0]!.models[0]!)] = true
  assert.equal(await tool.available(), true)
  const help = await tool.help({}, 'full-access') as { models: { id: string }[] }
  assert.deepEqual(help.models.map(m => m.id), ['coding-plan-vlm'])
  env.clear()
  assert.deepEqual(await mediaProviders(ctx, catalog), [])
  assert.equal(await tool.available(), false)
})

test('pay-as-you-go credentials expose creation tools while coding-plan-only tools require their own key', async () => {
  const { ctx, env } = configured()
  env.set('MINIMAX_CN_API_KEY', 'sk-api-payg-fixture')
  const catalog = { info: () => ({ version: '', toolVersion: 1, providers: [] }), provider: (id: string) => id === 'minimax' ? source : undefined }
  assert.deepEqual(await miniMaxAvailableAccounts(ctx, 'minimax-cn', 'vision'), [])
  assert.deepEqual(await miniMaxAvailableAccounts(ctx, 'minimax-cn', 'search'), [])
  assert.equal((await miniMaxAvailableAccounts(ctx, 'minimax-cn', 'speech')).length, 1)
  await assert.rejects(miniMaxCredential(ctx, 'minimax-cn', 'minimax-cn', 'vision'))
  const cards = await mediaProviders(ctx, catalog)
  assert(!cards[0]!.models.some(model => model.operation === 'vision' || model.operation === 'search'))
  assert(cards[0]!.models.some(model => model.operation === 'image_gen'))
  const flags = Object.fromEntries(source.media![0]!.models.map(model => [mediaKey('minimax-cn', model), true]))
  const vision = miniMaxExtension(ctx, catalog, () => flags, 'vision')
  assert.equal(await vision.available(), false)
  const help = await vision.help({}, 'full-access') as { models: unknown[] }
  assert.deepEqual(help.models, [])
  env.set('MINIMAX_CN_API_KEY', 'sk-cp-plan-fixture')
  assert.equal(await vision.available(), true)
  const chosen = sources(ctx).find(source => source.id === 'minimax-cn')!
  const other = await add(ctx.credentials, chosen.id, chosen.binding, 'API only', { type: 'api_key', key: 'sk-api-another-fixture' })
  await assert.rejects(miniMaxCredential(ctx, 'minimax-cn', other.id, 'search'))
  assert.deepEqual((await miniMaxAvailableAccounts(ctx, 'minimax-cn', 'search')).map(account => account.account), ['minimax-cn'])
})

async function workspace(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), 'dsh-minimax-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const { ctx, records, env } = configured()
  const fs = new LocalFileSystem(new Context(), { cwd: tmpdir(), diffBasisMaxBytes: 1024 })
  const state = { active: false }
  Object.assign(ctx, {
    fs, workingDirectory: { ensure: async () => home },
    get: (key: string) => key === 'planMode' ? { get: () => state } : undefined,
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write', workspaceRoot: home }) }
  })
  const exec = { signal: new AbortController().signal, agent: { session: {} } } as ToolRunContext
  const flags = Object.fromEntries(source.media![0]!.models.map(model => [mediaKey('minimax-cn', model), true]))
  const catalog = { info: () => ({ version: '', toolVersion: 1, providers: [] }), provider: (id: string) => id === 'minimax' ? source : undefined }
  return { home, ctx, exec, flags, catalog, state, records, env }
}

test('video submit returns its upstream task and repeated status never repeats the paid POST', async t => {
  const { ctx, exec, catalog, flags } = await workspace(t)
  const calls: { url: string; method?: string; body: unknown }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method, body: init.body && JSON.parse(String(init.body)) })
    return Response.json({
      base_resp: { status_code: 0 }, ...(init.method === 'POST'
        ? { task_id: 'durable-task' } : { task_id: 'durable-task', status: 'Success', file_id: 'completed-file' })
    })
  })
  const tool = miniMaxExtension(ctx, catalog, () => flags, 'video_gen')
  const args = { provider: 'minimax-cn', model: 'MiniMax-Hailuo-2.3' }
  const submit = await tool.run({ ...args, operation: 'submit', prompt: 'A slow pan', duration: 6 }, exec, () => { })
  assert.equal((submit as { task_id: string }).task_id, 'durable-task')
  for (let i = 0;i < 2;i++) {
    const status = await tool.run({ ...args, operation: 'status', task_id: 'durable-task' }, exec, () => { })
    assert.equal((status as { file_id: string }).file_id, 'completed-file')
  }
  assert.equal(calls.filter(call => call.method === 'POST').length, 1)
  assert.equal(calls.filter(call => call.method === 'GET').length, 2)
  assert.deepEqual(calls[0]!.body, { model: args.model, prompt: 'A slow pan', duration: 6 })
})

test('vision reads current local image bytes and returns only text and usage', async t => {
  const { ctx, exec, catalog, flags, home } = await workspace(t)
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  await writeFile(join(home, 'input.png'), png)
  let payload: Record<string, unknown> = {}
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer sk-cp-cn-fixture')
    payload = JSON.parse(String(init.body))
    return Response.json({ base_resp: { status_code: 0 }, content: 'A pixel', usage: { input_tokens: 1 } })
  })
  const tool = miniMaxExtension(ctx, catalog, () => flags, 'vision')
  const result = await tool.run({ provider: 'minimax-cn', model: 'coding-plan-vlm', image: 'input.png', prompt: 'Describe' }, exec, () => {})
  assert.match(String(payload.image_url), /^data:image\/(?:png|jpeg|webp);base64,/)
  assert.equal(payload.prompt, 'Describe')
  assert.deepEqual(result, { text: 'A pixel', usage: { input_tokens: 1 }, cost: null })
  assert(!JSON.stringify(result).includes('base64'))
})

test('approval changes and planning prevent media dispatch before the request', async t => {
  const { ctx, exec, catalog, flags, state } = await workspace(t)
  let calls = 0
  t.mock.method(globalThis, 'fetch', async () => { calls++; throw new Error('unexpected dispatch') })
  const tool = miniMaxExtension(ctx, catalog, () => flags, 'video_gen')
  const args = { provider: 'minimax-cn', model: 'MiniMax-Hailuo-2.3', operation: 'submit', prompt: 'x' }
  await assert.rejects(tool.run(args, exec, () => { throw new Error('revoked') }), /revoked/)
  state.active = true
  await assert.rejects(tool.run(args, exec, () => { }), /plan mode/)
  assert.equal(calls, 0)
})

test('speech requests native mono PCM and reports provider failures without leaking response text', async t => {
  const { ctx } = configured()
  const auth = await miniMaxCredential(ctx, 'minimax-cn')
  let payload: Record<string, unknown> = {}
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    payload = JSON.parse(String(init.body))
    return Response.json({ base_resp: { status_code: 123, status_msg: 'secret-provider-diagnostic' } })
  })
  await assert.rejects(miniMaxSpeech(auth, {
    model: 'speech-2.8-hd', text: 'Hello', voiceId: 'female-shaonv',
    format: 'pcm', sampleRate: 32000
  }, new AbortController().signal), e => !String(e).includes('secret-provider'))
  assert.deepEqual(payload.audio_setting, { format: 'pcm', sample_rate: 32000, channel: 1 })
  assert.deepEqual(payload.voice_setting, { voice_id: 'female-shaonv', speed: 1, vol: 1, pitch: 0 })
})

test('bounded responses cancel overflow and media image routing works without OpenAI models', async t => {
  await assert.rejects(boundedBody(new Response('too large'), 2), /byte limit/)
  const { ctx } = configured()
  const flags = { [mediaKey('minimax-cn', source.media![0]!.models[1]!)]: true }
  const tool = imageExtension(ctx, { provider: id => id === 'minimax' ? source : undefined }, () => flags)
  assert.equal(await tool.available(), true)
  const help = await tool.help({}, 'full-access') as { models: { id: string }[] }
  assert.equal(help.models[0]?.id, 'image-01')
})

test('media downloads pin public DNS, never send credentials and save the selected task without resubmission', async t => {
  const { ctx, home, exec, catalog, flags } = await workspace(t)
  const data = Buffer.from('000000186674797069736f6d0000020069736f6d69736f32', 'hex')
  const delivered: string[] = []
  const resolver = t.mock.method(dns, 'lookup', async (hostname: string) => [
    { address: hostname === 'cdn.example.com' ? '93.184.216.34' : '127.0.0.1', family: 4 },
  ])
  const download = t.mock.method(https, 'get', (url: URL, options: https.RequestOptions, cb: (stream: Readable) => void) => {
    assert.equal(options.headers, undefined)
    assert.equal(options.family, 4)
    assert.equal(url.hostname, 'cdn.example.com')
    assert(options.lookup)
    options.lookup(url.hostname, { family: 4 }, (error, address) => {
      assert.ifError(error)
      assert.equal(address, '93.184.216.34')
    })
    delivered.push(url.pathname)
    cb(Object.assign(Readable.from([data]), { statusCode: 200 }))
    return new EventEmitter()
  })
  syncBuiltinESMExports()
  t.after(() => {
    resolver.mock.restore()
    download.mock.restore()
    syncBuiltinESMExports()
  })
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const target = new URL(url)
    const base_resp = { status_code: 0 }
    if (target.pathname === '/v1/t2a_v2') {
      return Response.json({ base_resp, data: { audio: 'https://cdn.example.com/output.pcm' } })
    }
    assert.equal(init.method, 'GET')
    if (target.pathname === '/v1/query/video_generation') {
      assert.equal(target.searchParams.get('task_id'), 'existing-task')
      return Response.json({ base_resp, status: 'Success', file_id: 'video' })
    }
    assert.equal(target.pathname, '/v1/files/retrieve')
    assert.equal(target.searchParams.get('file_id'), 'video')
    return Response.json({ base_resp, file: { download_url: 'https://cdn.example.com/out.mp4' } })
  })
  await assert.rejects(downloadMedia('https://private.example.com/probe', exec.signal))
  assert.equal(delivered.length, 0)
  const tool = miniMaxExtension(ctx, catalog, () => flags, 'video_gen')
  await tool.run({ provider: 'minimax-cn', account: 'minimax-cn', model: 'MiniMax-Hailuo-2.3',
    operation: 'status', task_id: 'existing-task', output: 'video.mp4' }, exec, () => {})
  assert.deepEqual(await readFile(join(home, 'video.mp4')), data)
  const audio = await miniMaxSpeech(await miniMaxCredential(ctx, 'minimax-cn'), {
    model: 'speech-2.8-hd', text: 'Example', voiceId: 'female-shaonv', format: 'pcm',
  }, exec.signal)
  assert.deepEqual(audio.data, data)
  assert.deepEqual(delivered, ['/out.mp4', '/output.pcm'])
})

test('MiniMax search and speakers register with the native host and withdraw on credential loss', async t => {
  const host = new Context()
  t.after(async () => { await host.fiber.dispose() })
  const { ctx, env } = configured()
  host.provide('credentials', ctx.credentials)
  host.provide('settings', ctx.settings)
  host.provide('llm', ctx.llm)
  const id = 'minimax-cn'
  const search = { action: 'search', name: 'Search', id: 'coding-plan-search', billing: 'plan' }
  const speech = { action: 'speech', name: 'Speak', id: 'speech-2.8-hd', billing: 'api' }
  const media = [{ providerId: id, models: [search, speech] }]
  const flags: Record<string, boolean> = {}
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.minimaxi.com/v1/coding_plan/search')
    assert.deepEqual(JSON.parse(String(init.body)), { q: 'example' })
    return Response.json({ base_resp: { status_code: 0 }, organic: [{ title: 'Example', link: 'https://example.com' }] })
  })
  const refresh = installNativeExtensions(host, seedCatalog(), () => flags)
  await host.plugin(WebRuntime, { searchProvider: nativeExtensionId(id, search.action, search.id, id) })
  await host.plugin(TextToSpeech, { defaultProvider: nativeExtensionId(id, speech.action, speech.id, id) })
  await refresh()
  assert(!host.web.listProviders().search.length)
  assert(!host.textToSpeech.snapshot().providers.length)
  for (const m of media[0]!.models) flags[id + '/media/' + m.action + '/' + m.id] = true
  await refresh()
  assert.equal(host.web.listProviders().search.length, 1)
  assert.equal(host.textToSpeech.snapshot().providers.length, 1)
  assert.equal(host.textToSpeech.snapshot().providers[0]?.id, host.textToSpeech.snapshot().selected)
  assert.equal((await host.web.search({ query: 'example' })).sources.length, 1)
  env.set('MINIMAX_CN_API_KEY', 'sk-api-fixture')
  await refresh()
  assert(!host.web.listProviders().search.length)
  assert.equal(host.textToSpeech.snapshot().providers.length, 1)
  env.clear()
  await refresh()
  assert(!host.textToSpeech.snapshot().providers.length)
})

test('M3 retires for both MiniMax plan regions in the manager and DSH, leaving paid accounts and other models intact', async t => {
  const { ctx, env } = configured()
  const runtime = new LlmRuntime(new Context())
  const aliases = new Map<string, string>()
  const plans: string[] = []
  const paid: string[] = []
  const catalog = seedCatalog()
  for (const service of ['minimax', 'minimax-cn']) {
    const entry = catalog.provider('minimax')!.entries.find(e => e.binding.providerId === service)!
    assert(!entry.models.some(m => m.id === 'MiniMax-M3'))
    const source = sources(ctx).find(s => s.id === service)!
    const oauth = await add(ctx.credentials, service, source.binding, 'Plan', {
      type: 'oauth', region: service, access: 'plan-access', refresh: 'rotation', expires: Date.now() + 3600000,
    })
    const api = await add(ctx.credentials, service, source.binding, 'API', { type: 'api_key', key: 'api-fixture' })
    aliases.set(oauth.id, service)
    aliases.set(api.id, service)
    aliases.set('openvulcan-' + service, service)
    plans.push(oauth.id)
    paid.push(api.id)
  }
  class Adapter extends LlmAdapter {
    override async listModels(provider: string) {
      return [...(provider.startsWith('ov-account-') ? [] : ['MiniMax-M3']), 'MiniMax-M3.1-Flash',
        'MiniMax-M4-Highspeed'].map(id => ({ provider, id, name: id }))
    }
    override stream(): never { throw new Error('Unexpected inference.') }
  }
  t.after(runtime.registerAdapter(['minimax', 'minimax-cn', 'other', ...aliases.keys()], new Adapter()))
  const publication = publishModels(runtime, () => ({ models: {} }), id => aliases.get(id) ?? id,
    (service, owner) => miniMaxSubscription(ctx, service, owner))
  t.after(() => publication.dispose())
  const check = async (id: string, m3: boolean) => {
    const legacy = m3 && !id.startsWith('ov-account-')
    assert.equal((await publication.library(id)).some(m => m.id === 'MiniMax-M3'), legacy, id)
    assert.equal(await runtime.isModelInCatalog(id, 'MiniMax-M3'), legacy, id)
    assert.equal(await runtime.isModelInCatalog(id, 'MiniMax-M4-Highspeed'), m3, id)
    assert.equal(await runtime.isModelInCatalog(id, 'MiniMax-M3.1-Flash'), true, id)
  }
  for (const id of ['minimax-cn', 'openvulcan-minimax-cn', ...plans]) await check(id, false)
  for (const id of ['minimax', 'openvulcan-minimax', 'other', ...paid]) await check(id, true)
  env.set('MINIMAX_API_KEY', 'sk-cp-new')
  await check('minimax', false)
  env.set('MINIMAX_CN_API_KEY', 'api-key')
  await check('minimax-cn', true)
})

test('MiniMax plan video is model-scoped and never retries a failed subscription job on a paid account', async t => {
  const { ctx, env, exec } = await workspace(t)
  env.clear()
  const catalog = seedCatalog()
  const source = sources(ctx).find(s => s.id === 'minimax-cn')!
  const account = await add(ctx.credentials, source.id, source.binding, 'OAuth', {
    type: 'oauth', region: source.id, access: 'plan-access', refresh: 'rotation', expires: Date.now() + 3600000,
  })
  const model = 'MiniMax-Hailuo-2.3'
  const tool = miniMaxExtension(ctx, catalog, () => catalogMedia(catalog, 'native'), 'video_gen')
  const cards = async () => (await mediaProviders(ctx, catalog)).find(p => p.id === source.id)!.models
    .filter(m => m.operation === 'video_gen')
  assert.deepEqual((await cards()).map(m => [m.id, m.billing]), [[model, 'plan']])
  assert.equal(await tool.available(), true)
  const help = async () => (await tool.help({ provider: source.id }, 'full-access') as {
    models: { id: string; billing: string; accounts: { account: string; billing: string }[] }[]
  }).models
  assert.deepEqual((await help()).map(m => m.id), [model])
  for (const denied of ['MiniMax-Hailuo-2.3-Fast', 'MiniMax-Hailuo-02', 'S2V-01', 'MiniMax-H3']) {
    await assert.rejects(miniMaxCredential(ctx, source.id, account.id, 'video_gen', denied))
  }
  await assert.rejects(miniMaxCredential(ctx, 'minimax', account.id, 'video_gen', model))
  const methods: string[] = []
  let deny = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer plan-access')
    assert.equal(new URL(url).origin, 'https://api.minimaxi.com')
    methods.push(init.method!)
    return Response.json({ base_resp: { status_code: deny ? 1008 : 0 }, task_id: 'plan-task', status: 'Processing' })
  })
  const args = { provider: source.id, model, operation: 'submit', prompt: 'A slow pan' }
  const job = await tool.run(args, exec, () => {}) as { account: string; task_id: string }
  assert.equal(job.account, account.id)
  env.set('MINIMAX_CN_API_KEY', 'metered-key')
  const offer = (await help()).find(m => m.id === model)!
  assert.equal(offer.billing, 'both')
  assert.equal(offer.accounts.find(a => a.account === account.id)?.billing, 'plan')
  assert.equal(offer.accounts.find(a => a.account === source.id)?.billing, 'api')
  assert((await cards()).some(m => m.id === 'MiniMax-Hailuo-02' && m.billing === 'api'))
  await assert.rejects(tool.run(args, exec, () => {}))
  await tool.run({ provider: source.id, model, operation: 'status', account: job.account, task_id: job.task_id }, exec, () => {})
  deny = true
  await assert.rejects(tool.run({ ...args, account: account.id }, exec, () => {}))
  assert.deepEqual(methods, ['POST', 'GET', 'POST'])
  env.set('MINIMAX_CN_API_KEY', 'sk-cp-plan')
  assert.deepEqual((await cards()).map(m => [m.id, m.billing]), [[model, 'plan']])
})

test('device grants allow MiniMax plan tools only, never metered API media or the other region', async () => {
  const { ctx } = configured()
  const source = sources(ctx).find(s => s.id === 'minimax-cn')!
  const account = await add(ctx.credentials, source.id, source.binding, 'OAuth', {
    type: 'oauth', region: source.id, access: 'plan-access', refresh: 'rotation', expires: Date.now() + 3600000,
  })
  for (const tool of ['vision', 'search'] as const) {
    assert.equal((await miniMaxCredential(ctx, source.id, account.id, tool)).key, 'plan-access')
    await assert.rejects(miniMaxCredential(ctx, 'minimax', account.id, tool))
  }
  for (const tool of ['speech', 'image_gen', 'video_gen'] as const) {
    await assert.rejects(miniMaxCredential(ctx, source.id, account.id, tool))
  }
})
