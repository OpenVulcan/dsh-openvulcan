// Executed alongside each host's own dependencies. Test keys stay outside the plugin.
// 使用各宿主自己的依赖，临时签名密钥不进入安装包。
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mergeAdditions } from '../packages/accounts/additions.ts'
import { withLimits } from '../packages/accounts/services.ts'
import { resolveAdapterOptions, resolveListedCatalog } from '@deepseek-ai/dsh-llm-deepseek'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { Catalog, toolVersion } from '../packages/model-catalog/runtime.ts'
import seed from '../packages/model-catalog/builtin.json' with { type: 'json' }
import { PlanAccount } from '../packages/provider-chatgpt/account.ts'
import { PlanAdapter, supported } from '../packages/provider-chatgpt/adapter.ts'
import { planId } from '../packages/provider-chatgpt/contracts.ts'
import { api } from '../packages/provider-chatgpt/protocol.ts'
import { speeds } from '../packages/provider-chatgpt/speed.ts'
import { planKey, add } from '../packages/accounts/store.ts'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { designLogin } from '../packages/accounts/open-design.ts'
import { goSupplement, linkedNativeStore, nativeAccount, sources } from '../packages/accounts/native.ts'
import { accountUsage } from '../packages/accounts/usage.ts'
import { installCodexSpeed } from '../packages/accounts/codex-speed.ts'
import { zstdDecompressSync } from 'node:zlib'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { resolveProfiles } from '../packages/accounts/resolver.mjs'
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
const savedRecords = new Map()
const store = { async modifyRecord(key, apply) {
  const next = await apply(await this.readRecord(key))
  if (next) savedRecords.set(key, next)
  return this.readRecord(key)
}, readRecord: async key => {
  if (savedRecords.has(key)) return savedRecords.get(key)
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
        service_tiers: [{ id: 'priority' }, { id: 'ultrafast' }],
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
assert(!('service_tier' in calls[0]))
const other = new PlanAccount(store, supported, () => {}, live, planKey(alias))
const preferences = { [alias + '/' + id]: { owner: speeds(alternate.subject).owner, tier: 'priority' } }
const extra = new PlanAdapter({ openvulcanControl: { responseSpeeds: { get: () => preferences } } },
  other, () => ({}), () => ({}), () => 0, alias, 'ChatGPT · Work')
const accountFlags = { [alias + '/' + id]: false }
const isolatedExtra = new PlanAdapter({}, other, () => accountFlags, () => ({}), () => 0, alias)
assert.deepEqual(await isolatedExtra.listModels(alias), [])
assert.deepEqual((await new PlanAdapter({}, account, () => accountFlags).listModels(planId)).map(m => m.id), [id])
delete accountFlags[alias + '/' + id]
accountFlags[planId + '/' + id] = false
assert.deepEqual((await isolatedExtra.listModels(alias)).map(m => m.id), [id])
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
assert.equal(calls.at(-1).service_tier, 'priority')
preferences[alias + '/' + id].tier = 'ultrafast'
await Array.fromAsync(sameModel.stream({ ...options, provider: alias }))
assert.equal(calls.at(-1).service_tier, 'ultrafast')
other.dispose()
await assert.rejects(async () => Array.fromAsync(sameModel.stream({ ...options, provider: alias })))
visible = true
await account.command('refresh')
const retired = await adapter.prepareCall(planId, id)
await live.importSnapshot('openai', release(3, []))
await assert.rejects(async () => Array.fromAsync(retired.stream(options)))
assert.equal(calls.length, 3)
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
const designScope = { workspaceId: 'workspace/opaque', workspaceMemberId: 'fixture-member' }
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
  'stepfun.v1': { schema_version: 1, observed_at_ms: 1800000000000,
    plan: { state: 'known', name: 'Step Plan' }, quota: { state: 'known', allowed: true,
      credit_buckets: [{ type: 'paid', total: '90071992547409931', remaining: '90071992547409930',
        resets_at_ms: 1800000001000, expires_at_ms: 1800000002000 }] } },
  'tavily.v1': { account: { current_plan: 'fixture', plan_usage: 20, plan_limit: 100,
    paygo_usage: 2, paygo_limit: null, search_usage: 19, extract_usage: 3 },
  key: { usage: 8, limit: null, search_usage: 5, extract_usage: 3 } },
}
const coveredProtocols = new Set(usages.map(rule => rule.protocol))
for (const protocol of [...Object.keys(responses), 'commandcode.v1', 'open-design.v1']) {
  assert(coveredProtocols.has(protocol), 'The shipped signed catalog must exercise usage protocol ' + protocol)
}
for (const rule of usages) {
  const source = () => sources(quotaContext, shipped).find(s => s.id === rule.providerId)
  const selected = source()
  assert.deepEqual(selected?.usage, rule, rule.providerId)
  if (selected.managed) {
    assert(selected.gateway && !vendors.some(vendor => vendor.id === selected.id), selected.id)
    // An installed gateway must not confer its identity or quota authority on a same-named custom route.
    // 独立线路不能把账号或用量权限赋给同名自定义线路，即使其地址碰巧相同。
    for (const baseURL of ['https://other.invalid/v1', selected.gateway.baseURL]) {
      const shadowContext = {
        ...quotaContext,
        llm: { listConfigurableProviders: () => [...quotaContext.llm.listConfigurableProviders(), {
          provider: selected.id, displayName: 'Custom route', declared: true, settingsNs: 'pi', settingsPath: [selected.id],
        }] },
        settings: { describe: () => [{ ns: 'pi', value: { ...settings, [selected.id]: { api: 'openai-completions', baseURL } } }] },
      }
      const shadowed = sources(shadowContext, shipped).filter(s => s.id === selected.id)
      assert.equal(shadowed.length, 1)
      assert.equal(shadowed[0].managed, undefined)
      assert.equal(shadowed[0].usage, undefined)
      assert.notEqual(shadowed[0].binding, selected.binding)
    }
  } else {
    settings[rule.providerId] = { baseURL: 'https://other.invalid/v1' }
    assert.equal(source()?.usage, undefined)
    settings[rule.providerId] = { headers: { 'x-tenant': 'other' } }
    assert.equal(source()?.usage, undefined)
    if (rule.providerId === 'deepseek-official') settings[rule.providerId] = { apiKeyEnv: 'DEEPSEEK_API_KEY' }
    else delete settings[rule.providerId]
  }
  const key = (rule.protocol === 'mimo-plan.v1' ? 'tp-' : 'sk-') + 'fixture-' + rule.providerId
  function auth(value) {
    return rule.protocol === 'codex.v1' ? {
      type: 'oauth', access: value, refresh: 'fixture-refresh', accountId: 'fixture', expires: Date.now() + 60000,
    } : rule.protocol === 'open-design.v1' ? {
      type: 'oauth', access: 'runtime-' + value, refresh: '', controlKey: value,
      userId: 'fixture-owner', email: 'owner@example.invalid', expires: Number.MAX_SAFE_INTEGER,
    } : { type: 'api_key', key: value }
  }
  const records = new Map()
  const store = {
    listRecords: async () => Array.from(records, ([key, value]) => ({ key, kind: value.kind })),
    readRecord: async key => records.get(key),
    modifyRecord: async (key, update) => {
      const next = await update(records.get(key))
      if (next) records.set(key, next)
      return next
    },
    deleteRecord: async key => { records.delete(key) },
    resolve: async ref => { assert.equal(ref, 'DEEPSEEK_API_KEY'); return { value: key } },
  }
  const nativeKey = credentialKey('llm-pi-ai', rule.providerId)
  const credential = auth(key)
  records.set(nativeKey, credential.type === 'oauth' ? { kind: 'grant', payload: credential } : { kind: 'api-key', key })
  let expected = key, requests = 0
  globalThis.fetch = async (url, init) => {
    const request = new Request(url, init)
    requests++
    assert.equal(request.method, 'GET')
    assert.equal(request.redirect, 'error')
    assert.equal(request.headers.get('authorization'), 'Bearer ' + expected)
    if (rule.protocol === 'commandcode.v1') {
      const target = new URL(request.url)
      assert.equal(target.origin, 'https://api.commandcode.ai')
      if (target.pathname === '/alpha/whoami') return Response.json({ success: true, user: { id: 'fixture-owner' }, org: { id: 'fixture&org' } })
      assert.equal(target.searchParams.get('orgId'), 'fixture&org')
      if (target.pathname === '/alpha/billing/credits') return Response.json({
        credits: { belowThreshold: false, monthlyCredits: 70, purchasedCredits: 2.5, freeCredits: 0.25 },
        windowLimits: { limited: true, fiveHour: { used: 1.25, cap: 14, exceeded: false, resetAt: 1800000000000 } },
      })
      if (target.pathname === '/alpha/billing/subscriptions') return Response.json({ success: true,
        data: { status: 'active', planId: 'individual-goat', currentPeriodStart: '2026-12-01T00:00:00Z', currentPeriodEnd: '2027-01-01T00:00:00Z' } })
      assert.equal(target.pathname, '/alpha/usage/summary')
      assert.equal(target.searchParams.get('since'), '2026-12-01T00:00:00Z')
      return Response.json({ totalCost: 7, totalMonthlyCredits: 5, totalPurchasedCredits: 1.25, totalFreeCredits: 0.75 })
    }
    if (rule.protocol === 'open-design.v1') {
      const target = new URL(request.url)
      assert.equal(target.origin, 'https://amr-api.open-design.ai')
      if (target.pathname === '/api/v1/wallet/balance') return Response.json(designScope)
      assert.equal(target.pathname, '/api/v1/workspaces/workspace%2Fopaque/billing/preflight')
      return Response.json({ schemaVersion: 1, ...designScope, modelId: null, balanceUsd: '1.005',
        codingPlan: { workspaceId: designScope.workspaceId, eligible: true, tier: 'go', windows: [{
          policyId: 'fixture-policy', durationSeconds: 18000, resetMode: 'anchored_recurring',
          usedCredits: '7', limitCredits: '10', remainingCredits: '3', windowStart: null, resetsAt: null,
        }] } })
    }
    const origin = rule.protocol === 'codex.v1' ? 'https://chatgpt.com'
      : rule.protocol === 'go.v1' ? 'https://opencode.ai' : selected.endpoint
    assert.equal(request.url, origin + rule.path)
    return Response.json(responses[rule.protocol])
  }
  function checked(result) {
    assert(!JSON.stringify(result).includes(key))
    assert(result.windows.length || result.balances?.length || result.available === false)
  }
  checked(await accountUsage(store, selected, undefined, new AbortController().signal))
  const extra = await add(store, selected.id, selected.binding, 'Extra', auth(key + '-extra'))
  expected = key + '-extra'
  checked(await accountUsage(store, selected, extra, new AbortController().signal))
  const before = requests
  for (const row of [{ ...extra, provider: 'foreign-provider' }, { ...extra, binding: 'foreign-binding' }]) {
    await assert.rejects(accountUsage(store, selected, row, new AbortController().signal))
  }
  assert.equal(requests, before, 'Foreign account identities must be refused before network dispatch')
  if (rule.protocol === 'open-design.v1') {
    records.set(nativeKey, { kind: 'api-key', key: 'runtime-only' })
    await assert.rejects(accountUsage(store, selected, undefined, new AbortController().signal))
    assert.equal(requests, before, 'An OpenDesign runtime key cannot query account-control endpoints')
  }
}
console.log('Signed quota routes and credential boundaries checked:', usages.length)
{
  const provider = 'openai-codex'
  const profile = resolveProfiles({ [provider]: { transport: 'sse' } }).get(provider)
  const model = profile.piProvider.getModels().find(m => m.api === 'openai-codex-responses').id
  const profiles = new Map([[provider, profile]])
  const accountId = 'codex-fixture'
  const payload = { 'https://api.openai.com/auth': { chatgpt_account_id: accountId } }
  const access = 'test.' + Buffer.from(JSON.stringify(payload)).toString('base64url') + '.test'
  const auth = { type: 'oauth', access, refresh: 'fixture-refresh', expires: Date.now() + 3600000, accountId }
  const preferences = {}
  const config = { profiles: () => profiles, resolveApiKey: async () => undefined,
    auth: { authContext: { env: async () => undefined, fileExists: async () => false },
      credentials: { list: async () => [provider], read: async () => auth } } }
  const adapter = new PiAiAdapter(config)
  let cleanup
  const enabled = installCodexSpeed({
    llm: { adapters: new Map([[provider, { adapter }]]) },
    openvulcanControl: { responseSpeeds: { get: () => preferences } },
    credentials: { readRecord: async () => ({ kind: 'grant', payload: auth }) },
    on() {}, effect(fn) { cleanup = fn() },
  })
  assert(enabled())
  const bodies = []
  let catalogs = 0
  globalThis.fetch = async (url, init) => {
    const request = new Request(url, init)
    assert.equal(request.headers.get('authorization'), 'Bearer ' + access)
    if (request.url.startsWith('https://chatgpt.com/backend-api/codex/models?client_version=')) {
      assert.equal(request.headers.get('chatgpt-account-id'), accountId)
      catalogs++
      return Response.json({ models: [{ slug: model, visibility: 'list', service_tiers: [{ id: 'priority' }] }] })
    }
    assert.equal(request.url, 'https://chatgpt.com/backend-api/codex/responses')
    bodies.push(request.headers.get('content-encoding') === 'zstd'
      ? JSON.parse(zstdDecompressSync(await request.bytes())) : await request.json())
    const event = { type: 'response.completed', response: { id: 'codex-test', model, status: 'completed', output: [] } }
    return new Response('event: response.completed\ndata: ' + JSON.stringify(event) + '\n\n', {
      headers: { 'Content-Type': 'text/event-stream' },
    })
  }
  const run = async () => {
    const call = await adapter.prepareCall(provider, model)
    const chunks = await Array.fromAsync(call.stream({ provider, model, messages: options.messages }))
    assert.equal(chunks.at(-1).type, 'finish', JSON.stringify(chunks))
    return chunks.at(-1)
  }
  await run()
  assert.equal(catalogs, 0)
  assert(!('service_tier' in bodies.at(-1)))
  preferences[provider + '/' + model] = { owner: speeds(accountId).owner, tier: 'priority' }
  await run()
  assert.equal(bodies.at(-1).service_tier, 'priority')
  preferences[provider + '/' + model].tier = 'ultrafast'
  assert.equal((await run()).reason.kind, 'error')
  assert.equal(bodies.length, 2)
  assert.equal(catalogs, 1)
  cleanup()
  assert.equal(config.profiles(), profiles)
  await run()
  assert(!('service_tier' in bodies.at(-1)))
  console.log('Native Codex SSE speed, rejected tier and plugin cleanup checked')
}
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

// Exercise the actual SDK serializers. Stop at the HTTP boundary without invoking a model.
// 运行宿主 SDK 序列化，截获出站请求，不触发推理计费。
const shippedSources = sources(ctx, shipped)
for (const id of ['minimax', 'minimax-cn']) {
  const source = shippedSources.find(s => s.id === id)
  assert(source?.deviceLogin && source.key && source.oauth)
  settings[id] = { baseURL: 'https://other.invalid/anthropic' }
  assert(!sources(ctx).find(s => s.id === id).oauth)
  delete settings[id]
  const row = { id: 'ov-account-' + id, label: 'Plan', provider: id, binding: source.binding }
  const credential = { type: 'oauth', access: 'token-' + id, refresh: 'never-forward',
    region: id, expires: Date.now() + 3600000 }
  const { adapter } = nativeAccount(ctx, row, source, { read: async () => credential }, new AbortController().signal)
  const [model] = await adapter.listModels(row.id)
  assert(model)
  const seen = []
  globalThis.fetch = async (input, init) => {
    seen.push(new Request(input, init))
    return Response.json({ error: { message: 'end of interception' } }, { status: 400 })
  }
  const call = await adapter.prepareCall(row.id, model.id)
  await Array.fromAsync(call.stream({ ...options, provider: row.id, model: model.id, reasoningEffort: undefined }))
  assert.equal(seen.length, 1)
  const [request] = seen
  assert.equal(new URL(request.url).origin, source.endpoint)
  assert.equal(request.headers.get('authorization'), 'Bearer ' + credential.access)
  assert.equal(request.headers.get('x-api-key'), null)
  assert(!JSON.stringify([...request.headers]).includes(credential.refresh))
}
console.log('MiniMax OAuth inference headers checked in both regions')
const go = shippedSources.find(s => s.id === 'opencode-go')
const goModels = shipped.provider('opencode').entries.find(e => e.binding.providerId === go.id).models
const full = goSupplement(goModels, { getModels: () => [] })
{
  const known = getBuiltinModels(go.id)
  assert.deepEqual(go.supplement?.models ?? [], goModels.filter(model => !known.some(m => m.id === model.id)))
  const linked = linkedNativeStore({ ...ctx, credentials: { readRecord: async key => {
    assert.deepEqual(key, credentialKey('llm-pi-ai', go.id))
    return { kind: 'api-key', key: 'go-original' }
  } } }, go)
  assert(!await linked.read())
  settings[go.id] = { headers: {} }
  const configured = sources(ctx).find(s => s.id === go.id)
  assert.equal(configured.binding, go.binding)
  assert.equal(configured.legacyBinding, go.legacyBinding)
  assert.equal((await linked.read()).key, 'go-original')
  for (const changed of [{ headers: { 'x-tenant': 'elsewhere' } }, { api: 'openai-completions' },
    { baseURL: 'https://other.invalid/v1' }]) {
    settings[go.id] = changed
    const other = sources(ctx).find(s => s.id === go.id)
    assert.notEqual(other.binding, go.binding)
    assert.notEqual(other.legacyBinding, go.legacyBinding)
    assert(!await linked.read())
  }
  delete settings[go.id]
  assert(!await linked.read())
  settings[go.id] = { models: [{ id: 'restricted' }] }
  assert(!await linked.read())
  delete settings[go.id]
  const existing = new Set(known.map(m => m.id))
  assert(!go.supplement?.models.some(m => existing.has(m.id)))
  const mock = { info: () => ({ providers: [{ id: 'opencode', installed: { entries: [{
    binding: { kind: 'native', providerId: go.id }, protocol: 'pi-ai.v1', models: [{ ...goModels[0], id: 'future-go' }],
  }] } }] }) }
  const missing = sources(ctx, mock).find(s => s.id === go.id)
  const row = { id: 'ov-account-go', provider: go.id, label: 'Go', binding: go.binding }
  const extra = nativeAccount(ctx, row, missing, { read: async () => ({ type: 'api_key', key: 'go-key' }) },
    new AbortController().signal)
  const combined = await extra.adapter.listModels(row.id)
  assert.deepEqual(new Set(combined.map(m => m.id)), new Set([...existing, 'future-go']))
}
// Use the same discovery resolver as DeepSeek Account and exercise a listing refresh.
// 使用 DeepSeek 账号的真实发现逻辑，验证刷新目录后仍只覆盖指定模型。
{
  const { models: supported, maxTokens: routeMaxTokens } = resolveAdapterOptions({})
  const model = supported.find(m => m.contextWindow > 96000)
  assert(model)
  const listing = supported.map(m => ({
    id: m.id, requirement: { kind: 'none' },
    capabilities: { usable: true, facts: { contextWindow: m.contextWindow, inputModalities: m.inputModalities ?? ['text'] } },
  }))
  const overrides = { [model.id]: { contextWindow: 96000, maxTokens: 4096 } }
  const result = resolveListedCatalog({ supported, listing, routeMaxTokens, overrides })
  assert.deepEqual(result.overrideErrors, [])
  const updated = result.offered.find(m => m.id === model.id)
  assert.equal(updated.contextWindow, 96000)
  assert.equal(updated.maxTokens, 4096)
  assert.equal(result.offered.length, supported.length)
}
const services = shippedSources.filter(s => s.gateway?.models.length)
services.push({ ...go, gateway: full })
for (const entry of shipped.provider('qwen').entries) {
  const id = entry.binding.providerId
  const builtins = getBuiltinModels(id)
  if (!builtins.length) continue
  const existing = new Set(builtins.map(m => m.id))
  const known = builtins.find(m => entry.models.some(item => item.id === m.id))
  assert(known, id)
  const custom = { modelOverrides: { [known.id]: { name: 'Personal name', contextWindow: 360000 } } }
  settings[id] = structuredClone(custom)
  const find = () => sources(ctx, shipped).find(s => s.id === id)
  const source = find()
  const expected = entry.models.filter(m => !existing.has(m.id))
  assert.deepEqual(source.supplement?.models ?? [], expected)
  assert(source.automaticCatalog)
  const credentials = linkedNativeStore({ ...ctx, credentials: { readRecord: async address => {
    assert.deepEqual(address, credentialKey('llm-pi-ai', id))
    return { kind: 'api-key', key: 'fixture-' + id }
  } } }, source)
  assert.equal((await credentials.read()).key, 'fixture-' + id)
  const row = { id: 'ov-account-' + id, provider: id, label: 'Extra', binding: source.binding }
  const { adapter } = nativeAccount(ctx, row, source, credentials, new AbortController().signal)
  const combined = await adapter.listModels(row.id)
  assert.equal(combined.find(m => m.id === known.id).name, 'Personal name')
  assert.equal(combined.length, existing.size + expected.length)
  assert.deepEqual(new Set(combined.map(m => m.id)), new Set([...existing, ...entry.models.map(m => m.id)]))
  assert.deepEqual(settings[id], custom)
  const local = { id: 'local-extra', name: 'Manual', api: 'openai-completions', contextWindow: 128000, image: true }
  const extras = { additionalModels: { get: () => ({ [id]: [local, { ...local, id: known.id }] }) } }
  const manual = sources({ ...ctx, get: key => key === 'openvulcanControl' ? extras : undefined }, shipped).find(s => s.id === id)
  assert.deepEqual(manual.supplement.models.map(m => m.id), [...expected.map(m => m.id), local.id])
  assert.deepEqual(settings[id], custom)
  if (source.supplement) services.push({ ...source, gateway: source.supplement })
  settings[id] = { models: [{ id: known.id }] }
  assert.deepEqual(find().supplement.models, entry.models.filter(m => m.id !== known.id))
  for (const changed of [{ baseURL: 'https://other.invalid/v1' }, { headers: { 'x-profile': 'other' } },
    { api: 'openai-completions' }]) {
    settings[id] = changed
    assert(!find().supplement)
    assert(!await credentials.read())
  }
  delete settings[id]
  assert(!await credentials.read())
}
for (const { gateway } of services) {
  const model = gateway.models.find(m => m.maxContextWindow > 16000)
  if (!model) continue
  const key = gateway.id + '/' + model.id
  const limit = { contextWindow: 16000, maxTokens: 2048 }
  const scoped = withLimits(gateway, { [key]: limit })
  const updated = scoped.models.find(m => m.id === model.id)
  assert.equal(updated.contextWindow, limit.contextWindow)
  assert.equal(updated.maxOutputTokens, Math.min(limit.maxTokens, model.maxOutputTokens ?? Infinity))
  for (const m of gateway.models) if (m.id !== model.id) assert(scoped.models.includes(m))
  const lowered = { ...gateway, models: [{ ...model, maxContextWindow: 12000, maxOutputTokens: 1024 }] }
  const refreshed = withLimits(lowered, { [key]: limit }).models.find(m => m.id === model.id)
  assert.equal(refreshed.contextWindow, 12000)
  assert.equal(refreshed.maxOutputTokens, 1024)
  assert.equal(limit.contextWindow, 16000)
}
let requests = 0
for (const service of services) {
  const row = { id: 'ov-account-' + service.id, label: 'Work', provider: service.id, binding: service.binding }
  if (service.id === 'modelstudio') row.workspaceId = 'ws-qa'
  const key = 'key-' + service.id
  // Browser approval on Step Plan yields an API key, unlike an OpenDesign account grant.
  // Step Plan 网页授权发放 API 密钥，OpenDesign 账号则持有专属授权凭据。
  const auth = service.oauth && !service.key ? { type: 'oauth', access: key, refresh: '', controlKey: 'never-forward',
    expires: Number.MAX_SAFE_INTEGER } : { type: 'api_key', key }
  const { adapter } = nativeAccount(ctx, row, service, { read: async () => auth }, new AbortController().signal)
  if (service.gateway.owner === 'open-design') globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    assert.equal(request.url, service.gateway.baseURL + '/models')
    assert.equal(request.headers.get('authorization'), 'Bearer ' + key)
    assert.equal(request.redirect, 'error')
    return Response.json({ data: service.gateway.models.map(({ id }) => ({ id, kind: 'chat', enabled: true })) })
  }
  const offered = await adapter.listModels(row.id)
  assert.deepEqual(new Set(offered.map(m => m.id)), new Set(service.gateway.models.map(m => m.id)))
  const checkAll = ['stepfun', 'open-design', 'qwen', 'tokenrhythm'].includes(service.gateway.owner)
  const candidates = checkAll ? service.gateway.models : new Map(service.gateway.models.map(m => [m.api, m])).values()
  for (const model of candidates) {
    const seen = []
    globalThis.fetch = async (input, init) => {
      const r = new Request(input, init)
      seen.push({ url: r.url, headers: r.headers, body: await r.json(), redirect: r.redirect })
      return Response.json({ error: { message: 'end of interception' } }, { status: 400 })
    }
    const call = await adapter.prepareCall(row.id, model.id)
    const reasoningEffort = service.gateway.owner === 'open-design' && model.api !== 'openai-completions' ? 'high' : undefined
    let error
    try {
      await Array.fromAsync(call.stream({ ...options, provider: row.id, model: model.id, reasoningEffort }))
    } catch (e) { error = e }
    const route = service.id + '/' + model.api
    assert.equal(seen.length, 1, route + ': ' + error)
    const r = seen[0]
    assert(!JSON.stringify([...r.headers]).includes('never-forward'))
    assert.equal(r.redirect, 'error', route)
    const suffix = { 'openai-completions': '/chat/completions', 'openai-responses': '/responses',
      'anthropic-messages': '/messages' }[model.api]
    const root = service.id === go.id ? (model.api === 'anthropic-messages'
      ? '/anthropic/v1' : '/openai/v1') : ''
    if (model.api === 'google-generative-ai') {
      assert(r.url.startsWith(service.gateway.baseURL + '/google/v1beta/models/' + model.id + ':streamGenerateContent'), r.url)
      assert.equal(r.headers.get('x-goog-api-key'), key)
    } else {
      assert(suffix)
      const base = service.id === 'modelstudio'
        ? 'https://ws-qa.cn-beijing.maas.aliyuncs.com/compatible-mode/v1' : service.gateway.baseURL
      assert.equal(r.url.split('?')[0], base + root + suffix, route)
      assert.equal(r.body.model, model.id, route)
      assert(r.body.stream, route)
      if (reasoningEffort && model.api === 'anthropic-messages') {
        assert.equal(r.body.thinking.type, 'adaptive', model.id)
        assert.equal(r.body.output_config.effort, reasoningEffort, model.id)
      }
      if (reasoningEffort && model.api === 'openai-responses') assert.equal(r.body.reasoning.effort, reasoningEffort, model.id)
      assert.equal(r.headers.get('authorization'), 'Bearer ' + key, route)
      assert.equal(r.headers.get('x-api-key'), null, route)
    }
    requests++
  }
}
{
  const source = services.find(s => s.id === 'open-design')
  const manual = { id: 'fixture-extra', name: 'Fixture', api: 'anthropic-messages', contextWindow: 350000,
    maxTokens: 128000, image: true }
  const limits = { [source.id + '/' + manual.id]: { reasoningEfforts: { low: 'low', high: 'high' } } }
  const scoped = entry => withLimits({ ...entry,
    models: mergeAdditions(entry.models, entry.apis, [manual]) }, limits)
  const gateway = scoped(source.gateway)
  const accountGateway = scoped(services.find(s => s.id === 'open-design-account').gateway)
  assert.equal(accountGateway.models.find(m => m.id === manual.id).effortOverride, undefined)
  const row = { id: 'ov-account-grants', label: 'Grants', provider: source.id, binding: source.binding }
  let key = 'limited-fixture'
  const { adapter } = nativeAccount(ctx, row, { ...source, gateway },
    { read: async () => ({ type: 'api_key', key }) }, new AbortController().signal)
  let reads = 0
  globalThis.fetch = async (input, init) => {
    reads++
    const request = new Request(input, init)
    assert.equal(request.url, gateway.baseURL + '/models')
    const premium = request.headers.get('authorization') === 'Bearer premium-fixture'
    if (!premium) assert.equal(request.headers.get('authorization'), 'Bearer ' + key)
    if (!premium && key === 'revoked-fixture') return new Response(null, { status: 401 })
    return Response.json({ data: [{ id: manual.id, kind: 'chat', enabled: premium || key === 'limited-fixture' },
      { id: 'claude-opus-5.6', kind: 'chat', enabled: premium || key === 'other-fixture' }] })
  }
  const offered = async () => (await adapter.listModels(row.id)).map(m => m.id)
  assert.deepEqual(await offered(), [manual.id])
  const extra = await adapter.resolveModel(row.id, manual.id)
  assert.deepEqual(extra.reasoning?.efforts.map(e => e.id), ['low', 'high'])
  await assert.rejects(adapter.prepareCall(row.id, 'claude-opus-5.6'), /unavailable/)
  assert.equal(reads, 1)
  key = 'other-fixture'
  assert.deepEqual(await offered(), ['claude-opus-5.6'])
  await assert.rejects(adapter.resolveModel(row.id, manual.id), /unavailable/)
  key = 'revoked-fixture'
  assert.deepEqual(await offered(), [])
  await assert.rejects(adapter.prepareCall(row.id, 'claude-opus-5.6'), /unavailable/)
  assert.equal(reads, 3)
  // A second account shares the entry mapping, not the other account's entitlements.
  // 同一入口的账号共享档位映射，各自授权的模型仍须独立过滤。
  const second = { ...row, id: 'ov-account-second', label: 'Second' }
  const premium = nativeAccount(ctx, second, { ...source, gateway: scoped(source.gateway) },
    { read: async () => ({ type: 'api_key', key: 'premium-fixture' }) }, new AbortController().signal).adapter
  assert.deepEqual(new Set((await premium.listModels(second.id)).map(m => m.id)), new Set([manual.id, 'claude-opus-5.6']))
  const shared = await premium.resolveModel(second.id, manual.id)
  assert.deepEqual(shared.reasoning, extra.reasoning)
  assert.deepEqual(await offered(), [])
  assert.equal(reads, 4)
}
assert(services.length)
console.log('Managed inference serialization checked:', requests)
const challenge = { status: 'pending', deviceId: 'test', deviceSecret: 'hidden', userCode: '1234',
  activationUrl: 'https://open-design.ai/cloud/cli/activate?deviceId=test&userCode=1234',
  expiresAt: new Date(Date.now() + 50000).toISOString(), pollIntervalSeconds: 1 }
const login = () => designLogin.login({ signal: new AbortController().signal, notify(event) {
  assert.equal(event.type, 'device_code')
  assert(!JSON.stringify(event).includes('hidden'))
} })
globalThis.fetch = async () => Response.json({ ...challenge, deviceId: 'another' })
await assert.rejects(login)
globalThis.fetch = async (url, init) => {
  const token = url.endsWith('/test/token')
  if (token) assert.deepEqual(JSON.parse(init.body), { deviceSecret: 'hidden' })
  return Response.json(token ? { status: 'approved', user: { id: 'user', email: 'user@example.invalid' },
    runtimeKey: 'for-inference', controlKey: 'for-wallet' } : challenge)
}
assert.deepEqual(await designLogin.toAuth(await login()), { apiKey: 'for-inference' })
