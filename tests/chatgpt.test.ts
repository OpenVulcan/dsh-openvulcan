import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, type CredentialKey, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm/types'
import { recordedTier } from '../packages/usage/service-tier.ts'
import { PlanAccount } from '../packages/provider-chatgpt/account.ts'
import { PlanAdapter, planPayload, supported } from '../packages/provider-chatgpt/adapter.ts'
import { api, challenge, exchange, readGrant, type Grant } from '../packages/provider-chatgpt/protocol.ts'
import { effectiveWindow, readWindow, windowOptions } from '../packages/provider-chatgpt/windows.ts'
import { planId } from '../packages/provider-chatgpt/contracts.ts'

const signal = new AbortController().signal
const login = () => challenge(randomUUID(), 'http://127.0.0.1:12345/auth/callback')
const client = 'client-test'
const example: Grant = {
  client, subject: 'test', access: 'current', refresh: 'prior', expires: Date.now() + 3600_000,
  scopes: ['resource.invoke', 'chatgpt.tokens.use.direct'],
}
const callback = (state: string) => new URLSearchParams({ state, client_id: client, code: 'code-test' })
const key = credentialKey('openvulcan', 'chatgpt')
const recordFor = (grant: Grant): CredentialRecord => ({
  kind: 'grant', payload: { grant, registrations: [{ id: 'local', client: grant.client, subject: grant.subject }] },
})

class MemoryStore {
  rows = new Map<CredentialKey, CredentialRecord>()
  pending: Promise<unknown> = Promise.resolve()
  async readRecord(id: CredentialKey) { return this.rows.get(id) }
  async deleteRecord(id: CredentialKey) { this.rows.delete(id) }
  async modifyRecord(id: CredentialKey, apply: (value?: CredentialRecord) => Promise<CredentialRecord | undefined>) {
    const write = this.pending.then(async () => {
      const changed = await apply(this.rows.get(id))
      if (changed) this.rows.set(id, changed)
      return this.rows.get(id)
    })
    this.pending = write.catch(() => {})
    return write
  }
}

test('login callback rejects wrong state, declined consent and client substitution before exchange', async t => {
  const send = t.mock.method(globalThis, 'fetch', async () => { throw new Error() })
  const attempt = login()
  await assert.rejects(exchange(attempt, callback('wrong'), signal))
  const params = callback(attempt.state)
  params.set('error', 'access_denied')
  await assert.rejects(exchange(attempt, params, signal))
  params.delete('error')
  params.set('client_id', 'other')
  await assert.rejects(exchange(attempt, params, signal, example))
  assert.equal(send.mock.callCount(), 0)
  assert.throws(() => readGrant({ ...example, scopes: ['openid'] }))
  assert.throws(() => readGrant({ ...example, access: 'sk-test' }))
})

test('a signed token must match issuer, nonce, expiry, audience and returning account', async t => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const encode = (data: unknown) => Buffer.from(JSON.stringify(data)).toString('base64url')
  const attempt = login()
  const original = {
    iss: 'https://auth.openai.com', sub: example.subject, aud: client,
    nonce: attempt.nonce, exp: Math.floor(Date.now() / 1000) + 90,
  }
  let claims = original
  let tamper = false
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/jwks.json')) {
      return Response.json({ keys: [{ ...keys.publicKey.export({ format: 'jwk' }), kid: 'k' }] })
    }
    const payload = encode({ alg: 'RS256', kid: 'k' }) + '.' + encode(claims)
    const signature = sign('RSA-SHA256', Buffer.from(payload), keys.privateKey)
    if (tamper) signature.fill(0)
    return Response.json({ access_token: 'test', refresh_token: 'rotated', token_type: 'Bearer', expires_in: 3600,
      scope: example.scopes.join(' '), id_token: payload + '.' + signature.toString('base64url') })
  })
  const check = () => exchange(attempt, callback(attempt.state), signal, example)
  assert.equal((await check()).subject, original.sub)
  for (const altered of [{ iss: 'other' }, { sub: 'other' }, { nonce: 'other' }, { exp: 0 }, { aud: 'other' }]) {
    claims = { ...original, ...altered }
    await assert.rejects(check())
  }
  claims = original
  tamper = true
  await assert.rejects(check())
})

test('profile holds a stable UUID through cancellation and restart, without leaking a credential', async () => {
  const store = new MemoryStore()
  const open = async () => {
    const account = new PlanAccount(store, supported, () => {})
    try {
      const attempt = await account.command('start')
      const query = new URL(attempt.authorizationUrl!).searchParams
      assert.equal(query.get('resource'), api)
      assert.equal(query.get('agent_name_hint'), 'OpenVulcan')
      assert(!query.has('code_verifier'))
      await assert.rejects(account.command('start'))
      await account.command('cancel')
      assert.equal((await account.command('status')).pending, false)
      assert(!store.rows.has(key))
      return query
    } finally { account.dispose() }
  }
  const first = await open()
  const second = await open()
  assert.equal(first.get('ext_agent_host_id'), second.get('ext_agent_host_id'))
  for (const field of ['state', 'code_challenge', 'nonce']) assert.notEqual(first.get(field), second.get(field))
})

test('concurrent calls rotate a refresh token once, and prepared calls cannot outlive disconnect', async t => {
  const store = new MemoryStore()
  store.rows.set(key, recordFor(example))
  const model = supported.values().next().value!
  let refreshes = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === api + '/models') return Response.json({ models: [{ slug: model, display_name: model, visibility: 'list' }] })
    if (url.endsWith('/revoke')) return new Response()
    assert(url.endsWith('/token'))
    refreshes++
    return Response.json({ access_token: 'next', refresh_token: 'rotated', token_type: 'Bearer', expires_in: 3600 })
  })
  const account = new PlanAccount(store, supported, () => {})
  t.after(() => account.dispose())
  const adapter = new PlanAdapter({} as Context, account, () => ({}))
  const prepared = await adapter.prepareCall(planId, model)
  store.rows.set(key, recordFor({ ...example, expires: 1 }))
  const grants = await Promise.all([account.token(), account.token(), account.token()])
  assert(grants.every(grant => grant.refresh === 'rotated'))
  assert.equal(refreshes, 1)
  const status = JSON.stringify(await account.command('status'))
  assert(!status.includes('rotated') && !status.includes('next'))
  await account.command('disconnect')
  assert.deepEqual(await adapter.listModels(planId), [])
  assert.throws(() => prepared.stream({ model, provider: planId, messages: [] }))
  assert.deepEqual(store.rows.get(key), { kind: 'grant', payload: {
    registrations: [{ id: 'local', client, subject: example.subject, email: undefined }],
  } })
})

test('disconnect revokes the latest rotation, retries a failed service and keeps no tokens', async t => {
  const store = new MemoryStore()
  store.rows.set(key, recordFor(example))
  const revocations: (string | null)[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url === api + '/models') return Response.json({ models: [] })
    assert.equal(url, 'https://auth.openai.com/api/accounts/oauth/revoke')
    const form = new URLSearchParams(String(options.body))
    revocations.push(form.get('token'))
    return new Response(null, { status: 503 })
  })
  const account = new PlanAccount(store, supported, () => {})
  t.after(() => account.dispose())
  await account.initialized()
  store.rows.set(key, recordFor({ ...example, refresh: 'latest-refresh' }))
  const result = await account.command('disconnect')
  assert.deepEqual(revocations, ['latest-refresh', 'latest-refresh'])
  assert.equal(result.problem, 'revoke')
  assert.equal(result.signedIn, false)
  assert.equal(result.registrations.length, 1)
  assert(!JSON.stringify(store.rows.get(key)).includes('latest-refresh'))
  await assert.rejects(account.token())
})

test('another process changing the active registration invalidates stale calls and disconnects', async t => {
  const store = new MemoryStore()
  store.rows.set(key, recordFor(example))
  t.mock.method(globalThis, 'fetch', async () => Response.json({ models: [] }))
  const account = new PlanAccount(store, supported, () => {})
  t.after(() => account.dispose())
  await account.initialized()
  const replacement = recordFor({ ...example, client: 'another-client' })
  store.rows.set(key, replacement)
  await assert.rejects(account.token())
  await assert.rejects(account.command('disconnect'))
  assert.deepEqual(store.rows.get(key), replacement)
})

test('signed-out accounts can reuse only their own registration after restart', async t => {
  const store = new MemoryStore()
  const entries = ['a', 'b'].map(id => ({ id, client: 'client-' + id, subject: 'subject-' + id, email: 'same@example.org' }))
  store.rows.set(key, { kind: 'grant', payload: { registrations: entries } })
  const account = new PlanAccount(store, supported, () => {})
  t.after(() => account.dispose())
  const status = await account.command('status')
  assert.equal(status.signedIn, false)
  assert.deepEqual(status.registrations, entries.map(({ id, email }) => ({ id, email })))
  await assert.rejects(account.command('start', 'unknown'))
  for (const entry of entries) {
    const attempt = await account.command('start', entry.id, 'current-page')
    assert.equal((await account.command('status', undefined, 'current-page')).authorizationUrl, attempt.authorizationUrl)
    assert.equal((await account.command('status', undefined, 'other-page')).authorizationUrl, undefined)
    assert.equal((await account.command('status')).authorizationUrl, undefined)
    const params = new URL(attempt.authorizationUrl!).searchParams
    assert.equal(params.get('client_id'), entry.client)
    assert.equal(params.has('agent_name_hint'), false)
    await account.command('cancel')
    assert.equal((await account.command('status', undefined, 'current-page')).authorizationUrl, undefined)
  }
  const fresh = await account.command('start')
  assert.equal(new URL(fresh.authorizationUrl!).searchParams.get('client_id'), 'dynamic_agent_client')
})

test('direct Responses traffic echoes the turn header only within its original session and human turn', async t => {
  const store = new MemoryStore()
  store.rows.set(key, recordFor(example))
  const model = 'gpt-6.3-astra'
  const seen: (string | null)[] = []
  t.mock.method(globalThis, 'fetch', async (url: string | Request, init: RequestInit) => {
    if (url === api + '/models') return Response.json({ models: [{ slug: model, display_name: model, visibility: 'list' }] })
    const request = new Request(url, init)
    assert.equal(request.url, api + '/responses')
    assert.equal(request.headers.get('authorization'), 'Bearer ' + example.access)
    seen.push(request.headers.get('x-codex-turn-state'))
    const response = { id: 'resp-test', model, status: 'completed', output: [],
      service_tier: seen.length === 1 ? 'priority' : undefined, usage: { input_tokens: 25, output_tokens: 5, total_tokens: 30 } }
    const event = { type: 'response.completed', response }
    return new Response('event: response.completed\ndata: ' + JSON.stringify(event) + '\n\n', {
      headers: { 'Content-Type': 'text/event-stream', 'x-codex-turn-state': 'state-' + seen.length },
    })
  })
  const account = new PlanAccount(store, supported, () => {})
  t.after(() => account.dispose())
  const adapter = new PlanAdapter({} as Context, account, () => ({}))
  const prompt = () => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'test' }] })
  const first = prompt()
  async function call(id: string, input: ReturnType<typeof prompt>) {
    const options: GenerateOptions = {
      model, provider: planId, sessionId: id as GenerateOptions['sessionId'], messages: [input],
    }
    const chunks = await Array.fromAsync(adapter.stream(options))
    assert.equal(chunks.at(-1)?.type, 'finish')
    assert.equal(recordedTier(chunks.find(c=>c.type==='usage')?.usage),seen.length === 1 ? 'priority' : 'standard')
  }
  await call('session-a', first)
  await call('session-b', first)
  await call('session-a', first)
  await call('session-a', prompt())
  assert.deepEqual(seen, [null, null, 'state-1', null])
})

test('Responses removes incompatible sampling and cache controls without modifying the original', () => {
  const input = [{ role: 'developer', content: 'guide' }]
  const source = { input, temperature: 1, max_output_tokens: 80, prompt_cache_options: {},
    prompt_cache_retention: 'test', prompt_cache_key: 'key', store: true, stream: false }
  assert.deepEqual(planPayload(source), { input, prompt_cache_key: 'key', store: false, stream: true })
  assert.equal(source.temperature, 1)
})

test('plan capacity follows the account, stays separate per model, and clamps a saved choice on refresh', async t => {
  const store = new MemoryStore()
  store.rows.set(key, recordFor(example))
  const [first, second] = Array.from(supported)
  assert(first && second)
  let current = 500000
  let max = 872000
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, api + '/models')
    return Response.json({ models: [
      { slug: 'broken', display_name: 'broken', visibility: 'list', context_window: -42 },
      { slug: first, display_name: first, visibility: 'list', context_window: current, max_context_window: max },
      { slug: second, display_name: second, visibility: 'list', context_window: 272000, max_context_window: 872000 },
    ] })
  })
  const account = new PlanAccount(store, supported, () => {})
  t.after(() => account.dispose())
  const saved: Record<string, number> = {}
  const adapter = new PlanAdapter({} as Context, account, () => ({}), () => saved)
  const capacity = async (model: string) => (await adapter.resolveModel(planId, model)).context?.contextWindow
  const route = planId + '/' + first
  const prepared = await adapter.prepareCall(planId, first)
  assert.equal(prepared.model.context?.contextWindow, current)
  assert.equal(await capacity(second), 272000)
  saved[route] = 375000
  assert.equal(await capacity(first), 375000)
  assert.equal(prepared.model.context?.contextWindow, current)
  assert.equal(await capacity(second), 272000)
  saved[route] = 872000
  current = 450000
  max = 600000
  const updated = await account.command('refresh')
  assert.equal(updated.unavailable, 1)
  assert.deepEqual(updated.models.find(m => m.id === first)?.window, { recommended: current, maximum: max })
  assert.equal((await adapter.prepareCall(planId, first)).model.context?.contextWindow, max)
  assert.equal(saved[route], 872000)
  delete saved[route]
  assert.equal(await capacity(first), current)
  max = 1000000
  await account.command('refresh')
  saved[route] = 1000000
  assert.equal(await capacity(first), max)
})

test('window metadata distinguishes missing limits, invalid values, defaults and 1M eligibility', () => {
  assert.equal(readWindow({ context_window: null }), undefined)
  assert.equal(readWindow({ max_context_window: 375000 })?.recommended, 375000)
  assert.throws(() => readWindow({ context_window: '500000' }))
  assert.throws(() => readWindow({ context_window: 0 }))
  assert.throws(() => readWindow({ context_window: 500000, max_context_window: 272000 }))
  const implicit = readWindow({ context_window: 500000 })!
  assert.equal(effectiveWindow(implicit, 1000000), 500000)
  const larger = readWindow({ context_window: 375000, max_context_window: 1050000 })!
  assert.equal(effectiveWindow(larger), 375000)
  assert.equal(effectiveWindow(larger, 1000000), 1000000)
  assert.equal(windowOptions(larger).filter(n => n === larger.recommended).length, 1)
})

test('plan catalog updates reproject the signed-in account without changing the registration', async t => {
  const store = new MemoryStore()
  store.rows.set(key, recordFor(example))
  const [id, hidden] = Array.from(supported)
  assert(id && hidden)
  const spec = (id: string): import('../packages/model-catalog/runtime.ts').ModelSpec =>
    ({ id, name: id, input: ['text'], reasoningEfforts: [], contextWindow: 64000, maxContextWindow: 128000 })
  const entry: import('../packages/model-catalog/runtime.ts').Entry = {
    id: 'chatgpt-plan', binding: { kind: 'plugin', providerId: planId }, protocol: 'openai-responses.v1',
    models: [spec(id), spec('unavailable-model')],
  }
  const request = t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, api + '/models')
    return Response.json({ models: [
      { slug: id, display_name: 'From my account', visibility: 'list', context_window: 4096 },
      { slug: hidden, display_name: hidden, visibility: 'list' },
      { slug: 'unavailable-model', display_name: 'unknown', visibility: 'list' },
    ] })
  })
  const account = new PlanAccount(store, supported, () => {}, {
    provider: () => ({ provider: 'openai', version: '1.0.0', schemaVersion: 1, name: 'OpenAI',
      tool: { min: 1 }, entries: [entry] }),
  })
  t.after(() => account.dispose())
  const adapter = new PlanAdapter({} as Context, account, () => ({}))
  const models = await adapter.listModels(planId)
  const generation = account.generation
  assert.deepEqual(models.map(m => m.id), [id])
  assert.deepEqual(models.find(m => m.id === id)?.inputModalities, ['text'])
  assert.equal((await account.command('status')).unavailable, 2)
  assert.equal(account.models.find(m => m.id === id)?.window?.recommended, 4096)
  entry.models = [spec(hidden)]
  assert.deepEqual((await adapter.listModels(planId)).map(m => m.id), [hidden])
  assert.deepEqual(account.models.find(m => m.id === hidden)?.window, { recommended: 64000, maximum: 128000 })
  entry.models = []
  assert.deepEqual(await adapter.listModels(planId), [])
  assert.equal(account.generation, generation)
  assert.equal(request.mock.callCount(), 1)
})

test('legacy ChatGPT listings migrate once, survive offline restarts and refresh only on request', async t => {
  const store = new MemoryStore()
  const id = supported.values().next().value!
  let requests = 0
  let result: 'ok' | 'offline' | 'empty' = 'ok'
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, api + '/models')
    requests++
    if (result === 'offline') throw new Error('offline')
    return Response.json({ models: result === 'empty' ? [] :
      [{ slug: id, display_name: id, visibility: 'list', context_window: 272000 }] })
  })
  function start() {
    const account = new PlanAccount(store, supported, () => {})
    t.after(() => account.dispose())
    return account
  }
  store.rows.set(key, recordFor(example))
  assert.equal((await start().command('status')).models[0]?.id, id)
  result = 'offline'
  const second = start()
  assert.equal((await second.command('status')).models[0]?.window?.recommended, 272000)
  assert.equal(requests, 1)
  assert.equal((await second.command('refresh')).problem, 'catalog')
  assert.equal((await start().command('status')).models[0]?.id, id)
  assert.equal(requests, 2)
  result = 'empty'
  assert.deepEqual((await second.command('refresh')).models, [])
  assert.deepEqual((await start().command('status')).models, [])
  assert.equal(requests, 3)
  store.rows.set(key, recordFor(example))
  result = 'offline'
  assert.equal((await start().command('status')).problem, 'catalog')
  result = 'ok'
  const last = start()
  assert.equal((await last.command('status')).problem, 'catalog')
  assert.equal(requests, 4)
  assert.equal((await last.command('refresh')).models[0]?.id, id)
  assert.equal(requests, 5)
})
