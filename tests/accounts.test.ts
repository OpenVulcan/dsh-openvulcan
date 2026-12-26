import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { credentialKey, type CredentialKey, type CredentialProvider, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { Provider } from '@earendil-works/pi-ai'
import { localAuth, ProviderLogin } from '../packages/accounts/login.ts'
import { PlatformLogin, platformKey } from '../packages/accounts/deepseek.ts'
import { add, isolated, label, profiles, remove, rename } from '../packages/accounts/store.ts'
import { codexId } from '../packages/accounts/contracts.ts'
import { codexUsage, CodexLoginRequired, parseUsage } from '../packages/accounts/usage.ts'

function memory() {
  const data = new Map<CredentialKey, CredentialRecord>()
  const store = {
    async listRecords() { return Array.from(data, ([key, record]) => ({ key, kind: record.kind })) },
    async readRecord(key) { return data.get(key) },
    async describeRecord(key) { return { configured: data.has(key), writable: true } },
    async deleteRecord(key) { data.delete(key) },
    async modifyRecord(key, update) {
      const next = await update(data.get(key))
      if (next) data.set(key, next)
      return data.get(key)
    },
  } satisfies Pick<CredentialProvider, 'listRecords' | 'readRecord' | 'describeRecord' | 'deleteRecord' | 'modifyRecord'>
  return { store, data }
}

test('Codex usage preserves real windows, optional resets, additional limits and finite credits', () => {
  const quota = parseUsage({
    plan_type: 'team',
    rate_limit: { primary_window: { used_percent: 0, reset_at: 100, limit_window_seconds: 18000 },
      secondary_window: { used_percent: 115, reset_at: 0 } },
    additional_rate_limits: [{ limit_name: 'Extra', rate_limit: { secondary_window: { used_percent: 42.5 } } }],
    credits: { has_credits: true, unlimited: false, balance: '0.50000' },
  })
  assert.equal(quota.credits, '0.50000')
  assert.equal(quota.plan, 'team')
  assert.equal(quota.windows.find(w => w.seconds === 18000)?.reset, 100000)
  assert.equal(quota.windows.find(w => w.name === 'Extra')?.remaining, 57.5)
  assert.equal(quota.windows.find(w => w.remaining === 0)?.reset, undefined)
  assert.equal(quota.windows.find(w => w.slot === 'primary')?.remaining, 100)
  assert.throws(() => parseUsage({ rate_limit: { primary_window: { used_percent: null } } }))
  assert.throws(() => parseUsage({ credits: { has_credits: true, unlimited: true, balance: '100' } }))
})

test('Codex quota requests pin each native or additional OAuth account and reject API keys and late results', async t => {
  const { store, data } = memory()
  const key = credentialKey('llm-pi-ai', codexId)
  const grant = (id: string) => ({ type: 'oauth' as const, access: 'access-' + id, refresh: 'rotate-' + id,
    accountId: id, expires: Date.now() + 120000 })
  const extra = await add(store, codexId, 'test', 'Work', grant('work'))
  const other = await add(store, 'openai', 'test', 'API', { type: 'api_key', key: 'api' })
  const signal = new AbortController().signal
  const send = t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://chatgpt.com/backend-api/wham/usage')
    assert.equal(init.redirect, 'error')
    const headers = new Headers(init.headers)
    const id = headers.get('ChatGPT-Account-Id')
    assert.equal(headers.get('Authorization'), 'Bearer access-' + id)
    return Response.json({ rate_limit: { primary_window: { used_percent: id === 'work' ? 77 : 18 } } })
  })
  await assert.rejects(codexUsage(store, undefined, signal), CodexLoginRequired)
  await assert.rejects(codexUsage(store, other, signal), CodexLoginRequired)
  data.set(key, { kind: 'api-key', key: 'not-oauth' })
  await assert.rejects(codexUsage(store, undefined, signal), CodexLoginRequired)
  assert.equal(send.mock.callCount(), 0)
  data.set(key, { kind: 'grant', payload: grant('main') })
  const results = await Promise.all([codexUsage(store, undefined, signal), codexUsage(store, extra, signal)])
  assert.deepEqual(results.map(result => result.windows.map(w => w.remaining)), [[82], [23]])
  assert(!JSON.stringify(results).includes('access-'))
  send.mock.mockImplementation(async () => {
    await remove(store, extra.id)
    return Response.json({ rate_limit: { primary_window: { used_percent: 30 } } })
  })
  await assert.rejects(codexUsage(store, extra, signal))
  send.mock.mockImplementation(async () => new Response('Private upstream error', { status: 401 }))
  await assert.rejects(codexUsage(store, undefined, signal), CodexLoginRequired)
})

test('expired Codex grants rotate under the correct record and refuse a change of identity', async t => {
  const { store, data } = memory()
  const key = credentialKey('llm-pi-ai', codexId)
  const expired = { type: 'oauth' as const, accountId: 'first', access: 'old', refresh: 'original', expires: 1 }
  data.set(key, { kind: 'grant', payload: expired })
  const extra = await add(store, codexId, 'test', 'Other', { ...expired, accountId: 'second', refresh: 'extra' })
  let account = 'second'
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const claims = { 'https://api.openai.com/auth': { chatgpt_account_id: account } }
    const access = 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.signature'
    if (url === 'https://auth.openai.com/oauth/token') {
      sent.push(new URLSearchParams(String(init.body)).get('refresh_token')!)
      return Response.json({ access_token: access, refresh_token: 'new', expires_in: 3600 })
    }
    assert.equal(url, 'https://chatgpt.com/backend-api/wham/usage')
    assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer ' + access)
    return Response.json({ rate_limit: { primary_window: { used_percent: 33 } } })
  })
  const signal = new AbortController().signal
  await codexUsage(store, extra, signal)
  const rotated = await isolated(store, extra).read(extra.id)
  assert(rotated?.type === 'oauth' && rotated.refresh === 'new')
  await assert.rejects(codexUsage(store, undefined, signal), CodexLoginRequired)
  assert.deepEqual(data.get(key), { kind: 'grant', payload: expired })
  account = 'first'
  await codexUsage(store, undefined, signal)
  await codexUsage(store, undefined, signal)
  assert.deepEqual(sent, ['extra', 'original', 'original'])
})

test('rotating, renaming and removing one account never writes other grants or returns credentials in the directory', async () => {
  const { store, data } = memory()
  const original = credentialKey('openvulcan', 'chatgpt')
  const initial = { kind: 'grant', payload: { private: 'primary' } } as const
  data.set(original, initial)
  const a = await add(store, 'vendor', 'binding', 'Work', { type: 'api_key', key: 'first-key' })
  const b = await add(store, 'vendor', 'binding', 'Home', { type: 'api_key', key: 'second-key' })
  const first = isolated(store, a)
  const second = isolated(store, b)
  await assert.rejects(first.read(b.id))
  await assert.rejects(first.modify(b.id, async () => undefined))
  await assert.rejects(first.delete(b.id))
  const renamed = await rename(store, a, '  Main  ')
  assert.equal(renamed.label, 'Main')
  await first.modify(a.id, async () => ({ type: 'api_key', key: 'rotated' }))
  assert.deepEqual(await profiles(store), [renamed, b])
  assert.deepEqual(await first.read(a.id), { type: 'api_key', key: 'rotated' })
  await remove(store, a.id)
  await assert.rejects(first.modify(a.id, async () => ({ type: 'api_key', key: 'late' })))
  assert.deepEqual(await profiles(store), [b])
  assert.deepEqual(await second.read(b.id), { type: 'api_key', key: 'second-key' })
  assert.equal(data.get(original), initial)
  assert.equal(await localAuth.env(), undefined)
  for (const invalid of ['', ' ', 'a\nb', 'x'.repeat(49), 90]) assert.throws(() => label(invalid))
})

test('interactive OAuth prompts are account- and step-scoped and never publish the reply', async () => {
  const { store } = memory()
  const account = await add(store, 'test', 'binding', 'Work')
  const login = new ProviderLogin()
  const saved = isolated(store, account)
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  let started!: () => void
  const prompt = new Promise<void>(resolve => { started = resolve })
  const provider: Provider = {
    id: account.id, name: 'test', getModels: () => [],
    stream() { throw new Error() }, streamSimple() { throw new Error() },
    auth: { oauth: { name: 'test',
      async login(interaction) {
        started()
        const access = await interaction.prompt({ type: 'secret', message: 'code' })
        return { type: 'oauth', refresh: 'refresh', access, expires: Date.now() + 3600000 }
      },
      async refresh(auth) { return auth },
      async toAuth(auth) { return { apiKey: auth.access } },
    } },
  }
  login.start(account.id, provider, saved, 'oauth', finish)
  await prompt
  const step = login.challenge?.step
  assert(step)
  assert.throws(() => login.answer('wrong', step, 'other'))
  assert.throws(() => login.answer(account.id, step - 1, 'other'))
  login.answer(account.id, step, 'private')
  assert.throws(() => login.answer(account.id, step, 'other'))
  await done
  assert.equal(login.failed, undefined)
  assert.equal(login.challenge, undefined)
  const actual = await saved.read(account.id)
  assert(actual?.type === 'oauth' && actual.access === 'private')
})

test('DeepSeek platform logins release only their own grant to the official origin and revoke independently', async t => {
  const { store, data } = memory()
  const grant = (token: string): CredentialRecord => ({
    kind: 'grant', payload: { version: 1, token, issuer: 'https://platform.deepseek.com' },
  })
  const main = credentialKey('deepseek-account-platform', 'default')
  data.set(main, grant('main'))
  data.set(platformKey('one'), grant('first'))
  data.set(platformKey('two'), grant('second'))
  const disposed = new AbortController()
  t.after(() => disposed.abort())
  const one = new PlatformLogin(store, 'one', disposed.signal, () => {})
  const two = new PlatformLogin(store, 'two', disposed.signal, () => {})
  const url = 'https://api.deepseek.com/anthropic/v1/messages'
  const [first, second] = await Promise.all([one.credential(url), two.credential(url)])
  assert.equal(first?.headers['x-dsh-auth-token'], 'first')
  assert.equal(second?.headers['x-dsh-auth-token'], 'second')
  assert.equal(await one.credential('https://other.invalid/models'), undefined)
  await first?.reject?.()
  assert.equal(first?.revoked.aborted, true)
  assert.equal(await one.credential(url), undefined)
  assert.equal(second?.revoked.aborted, false)
  assert.deepEqual(data.get(main), grant('main'))
  assert.deepEqual(data.get(platformKey('two')), grant('second'))
})
