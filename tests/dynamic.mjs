// Executed alongside each host's own dependencies. Test keys stay outside the plugin.
// 使用各宿主自己的依赖，临时签名密钥不进入安装包。
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Catalog, toolVersion } from '../packages/model-catalog/runtime.ts'
import seed from '../packages/model-catalog/builtin.json' with { type: 'json' }
import { PlanAccount } from '../packages/provider-chatgpt/account.ts'
import { PlanAdapter, supported } from '../packages/provider-chatgpt/adapter.ts'
import { planId } from '../packages/provider-chatgpt/contracts.ts'
import { api } from '../packages/provider-chatgpt/protocol.ts'
import { planKey } from '../packages/accounts/store.ts'
import { nativeAccount, sources } from '../packages/accounts/native.ts'
import { accountUsage } from '../packages/accounts/usage.ts'
import { builtinProviders, getBuiltinModels, getAllBuiltinModels } from '@earendil-works/pi-ai/providers/all'

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const id = 'fixture-new-responses'
assert(!supported.has(id))
const spec = { id, name: id, contextWindow: 64000, maxContextWindow: 90000,
  maxOutputTokens: 8192, input: ['text'], reasoningEfforts: ['high'], responsesFeatures: [] }
function release(n, models) {
  const tool = { min: toolVersion }, version = '1.0.' + n
  const document = JSON.stringify({ schemaVersion: 1, provider: 'openai', name: 'OpenAI', tool, version,
    entries: [{ id: 'chatgpt-plan', binding: { kind: 'plugin', providerId: planId }, protocol: 'openai-responses.v1', models }] })
  const body = { schemaVersion: 1, version: '2026.01.01.' + n, providers: {
    openai: { tool, version, name: 'OpenAI', sha256: createHash('sha256').update(document).digest('hex') },
  } }
  return { index: { ...body, signature: sign(null, Buffer.from(JSON.stringify(body)), privateKey).toString('base64') }, document }
}

const initial = release(1, [])
const home = process.argv[2]
let updates = 0, discoveries = 0
const catalog = () => new Catalog(home, publicKey.export({ type: 'spki', format: 'pem' }),
  initial.index, { openai: initial.document }, () => updates++)
const live = catalog()
const grant = { subject: 'subject', client: 'fixture', expires: Date.now() + 3600000,
  scopes: ['resource.invoke', 'chatgpt.tokens.use.direct'], access: 'test-access', refresh: 'refresh' }
const alias = 'ov-account-test'
const alternate = { ...grant, subject: 'another', client: 'other-app', access: 'test-other' }
const store = { readRecord: async key => {
  const saved = key === planKey(alias) ? alternate : grant
  return { kind: 'grant', payload: { grant: saved,
    registrations: [{ id: 'registration', client: saved.client, subject: saved.subject }] } }
} }
const calls = []
const sent = []
let visible = true
globalThis.fetch = async (url, init) => {
  const request = new Request(url, init)
  const auth = request.headers.get('authorization')
  assert(['Bearer test-access', 'Bearer test-other'].includes(auth))
  if (request.url === api + '/models') {
    discoveries++
    return Response.json({ models: [
      { slug: id, display_name: id, visibility: visible || auth === 'Bearer test-other' ? 'list' : 'hide',
        context_window: auth === 'Bearer test-other' ? 32000 : 48000 },
      { slug: 'hidden', visibility: 'hide' }, { slug: 'unlisted', display_name: 'other', visibility: 'list' },
    ] })
  }
  assert.equal(request.url, api + '/responses')
  const body = await request.json()
  calls.push(body)
  sent.push(auth)
  const event = { type: 'response.completed', response: { id: 'resp-test', model: id, status: 'completed', output: [] } }
  return new Response('event: response.completed\ndata: ' + JSON.stringify(event) + '\n\n', {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}
const account = new PlanAccount(store, supported, () => {}, live)
const adapter = new PlanAdapter({}, account, () => ({}))
assert.deepEqual(await adapter.listModels(planId), [])
await live.importSnapshot('openai', release(2, [spec, { ...spec, id: 'hidden' }, { ...spec, id: 'not-authorized' }]))
assert.equal(updates, 1)
assert.equal(discoveries, 1)
assert.deepEqual((await adapter.listModels(planId)).map(m => m.id), [id])
for (const absent of ['hidden', 'not-authorized', 'unlisted']) await assert.rejects(adapter.resolveModel(planId, absent))
const prepared = await adapter.prepareCall(planId, id)
assert.equal(prepared.model.context.contextWindow, 48000)
assert.deepEqual(prepared.model.inputModalities, ['text'])
const options = { provider: planId, model: id, reasoningEffort: 'high', messages: [
  createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'probe' }] }),
] }
const chunks = await Array.fromAsync(prepared.stream(options))
assert.equal(chunks.at(-1).type, 'finish')
assert.equal(calls.length, 1)
assert.equal(calls[0].model, id)
assert.equal(calls[0].reasoning.effort, 'high')
assert(calls[0].context_management[0].compact_threshold > 0 && !calls[0].store && calls[0].stream)
assert(!('max_output_tokens' in calls[0]))
const other = new PlanAccount(store, supported, () => {}, live, planKey(alias))
const extra = new PlanAdapter({}, other, () => ({}), () => ({}), () => 0, alias, 'ChatGPT · Work')
const sameModel = await extra.prepareCall(alias, id)
assert.equal(sameModel.model.context.contextWindow, 32000)
assert.equal((await extra.listModels(alias))[0].provider, alias)
const restored = catalog()
await restored.restore()
assert(restored.provider('openai').entries.some(e => e.models.some(m => m.id === id)))
const stale = await adapter.prepareCall(planId, id)
visible = false
await account.command('refresh')
await assert.rejects(async () => Array.fromAsync(stale.stream(options)))
await Array.fromAsync(sameModel.stream({ ...options, provider: alias }))
assert.deepEqual(sent, ['Bearer test-access', 'Bearer test-other'])
other.dispose()
await assert.rejects(async () => Array.fromAsync(sameModel.stream({ ...options, provider: alias })))
visible = true
await account.command('refresh')
const retired = await adapter.prepareCall(planId, id)
await live.importSnapshot('openai', release(3, []))
await assert.rejects(async () => Array.fromAsync(retired.stream(options)))
assert.equal(calls.length, 2)
account.dispose()
console.log('Dynamic signed model, authorization and retirement passed')

// Keep the real host adapters and replace only the network and credential store.
// 使用真实宿主适配器，仅替换网络和测试凭据。
const vendors = builtinProviders().filter(p => getBuiltinModels(p.id).length || !getAllBuiltinModels(p.id).length)
const settings = {}
const ctx = {
  llm: { listConfigurableProviders: () => vendors.map(p => ({
    provider: p.id, displayName: p.name, declared: false, settingsNs: 'pi', settingsPath: [p.id],
  })) },
  settings: { describe: () => [{ ns: 'pi', value: settings }] },
  get: () => undefined, waterfall: (...args) => args.at(-1)(),
}
const directory = sources(ctx)
const shipped = new Catalog(process.argv[2], seed.publicKey, seed.index, seed.documents)
const usages = shipped.info().providers.flatMap(p => p.installed.usage ?? [])
const quotaContext = { ...ctx, llm: { listConfigurableProviders: () => [
  ...ctx.llm.listConfigurableProviders(),
  { provider: 'deepseek-official', displayName: 'DeepSeek API', settingsNs: 'pi', settingsPath: ['deepseek-official'] },
] } }
settings['deepseek-official'] = { apiKeyEnv: 'DEEPSEEK_API_KEY' }
const responses = {
  'codex.v1': { rate_limit: { primary_window: { used_percent: 21 } } },
  'minimax.v1': { base_resp: { status_code: 0 }, model_remains: [{ model_name: 'general',
    current_interval_total_count: 10, current_interval_usage_count: 3,
    current_weekly_total_count: 30, current_weekly_usage_count: 7 }] },
  'deepseek.v1': { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '20' }] },
  'mimo-balance.v1': { object: 'balance', is_available: true, balance_infos: [{ currency: 'USD', total_available: '1' }] },
  'mimo-plan.v1': { object: 'token_plan', plan_code: 'pro', period: { end_at: '2027-01-01 00:00:00' },
    quota: { total_credits: 100, remaining_credits: 70, used_credits: 30 } },
  'go.v1': { product: 'go', access: null },
  'kimi.v1': { usage: { limit: '100', used: 73 } },
  'openrouter.v1': { data: { total_credits: 300, total_usage: 10.5 } },
}
for (const rule of usages) {
  const source = () => sources(quotaContext, shipped).find(s => s.id === rule.providerId)
  assert.deepEqual(source()?.usage, rule)
  const key = (rule.protocol === 'mimo-plan.v1' ? 'tp-' : 'sk-') + 'fixture-' + rule.providerId
  const store = {
    readRecord: async () => rule.protocol === 'codex.v1' ? { kind: 'grant', payload: {
      type: 'oauth', access: key, refresh: 'fixture-refresh', accountId: 'fixture', expires: Date.now() + 60000,
    } } : { kind: 'api-key', key },
    resolve: async ref => { assert.equal(ref, 'DEEPSEEK_API_KEY'); return { value: key } },
  }
  globalThis.fetch = async (url, init) => {
    const request = new Request(url, init)
    assert.equal(request.method, 'GET')
    assert.equal(request.redirect, 'error')
    assert.equal(request.headers.get('authorization'), 'Bearer ' + key)
    const origin = rule.protocol === 'codex.v1' ? 'https://chatgpt.com'
      : rule.protocol === 'go.v1' ? 'https://opencode.ai' : source().endpoint
    assert.equal(url, origin + rule.path)
    return Response.json(responses[rule.protocol])
  }
  const result = await accountUsage(store, source(), undefined, new AbortController().signal)
  assert(!JSON.stringify(result).includes(key))
  assert(result.windows.length || result.balances?.length || result.available === false)
  settings[rule.providerId] = { baseURL: 'https://other.invalid/v1' }
  assert.equal(source()?.usage, undefined)
  settings[rule.providerId] = { headers: { 'x-tenant': 'other' } }
  assert.equal(source()?.usage, undefined)
  delete settings[rule.providerId]
}
console.log('Signed quota routes and credential boundaries checked:', usages.length)
const routes = new Map()
globalThis.fetch = async () => { throw new Error('Unexpected network access') }
for (const vendor of vendors) {
  const source = directory.find(s => s.id === vendor.id)
  assert(source && (source.key || source.oauth || source.interactive), vendor.id)
  const row = { id: 'ov-account-' + vendor.id, label: 'Work', provider: vendor.id, binding: source.binding }
  const life = new AbortController()
  const { adapter } = nativeAccount(ctx, row, source, { read: async () => undefined }, life.signal)
  assert.deepEqual(await adapter.listModels(row.id), [], vendor.id)
  life.abort()
}
const openai = directory.find(s => s.id === 'openai')
settings.openai = { baseURL: 'https://other.invalid/v1' }
assert.notEqual(sources(ctx).find(s => s.id === 'openai').binding, openai.binding)
settings.openai = { headers: { Authorization: 'fixture' } }
assert(!sources(ctx).some(s => s.id === 'openai'))
delete settings.openai
const nativeId = getBuiltinModels('openai').find(model => model.api === 'openai-responses').id
const nativeCalls = []
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init)
  assert.equal(request.url, api + '/responses')
  const body = await request.json()
  assert.equal(body.model, nativeId)
  nativeCalls.push(request.headers.get('authorization'))
  const event = { type: 'response.completed', response: { id: 'resp-work', model: nativeId, status: 'completed', output: [] } }
  return new Response('event: response.completed\ndata: ' + JSON.stringify(event) + '\n\n', {
    headers: { 'Content-Type': 'text/event-stream' },
  })
}
for (const name of ['one', 'two']) {
  const row = { id: 'ov-account-' + name, label: name, provider: openai.id, binding: openai.binding }
  const life = new AbortController()
  const { adapter } = nativeAccount(ctx, row, openai, { read: async () => ({ type: 'api_key', key: 'fixture-' + name }) }, life.signal)
  const prepared = await adapter.prepareCall(row.id, nativeId)
  routes.set(row.id, { life, run: () => Array.fromAsync(prepared.stream({ ...options,
    provider: row.id, model: nativeId, reasoningEffort: undefined })) })
}
const nativeResults = await Promise.all([...routes.values()].map(entry => entry.run()))
assert(nativeResults.every(chunks => chunks.at(-1).type === 'finish'))
for (const route of routes.values()) {
  route.life.abort()
  await assert.rejects(route.run)
}
assert.deepEqual(nativeCalls.sort(), ['Bearer fixture-one', 'Bearer fixture-two'])
console.log('Native accounts checked:', vendors.length, 'and concurrent API key isolation passed')
