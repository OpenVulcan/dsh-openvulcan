import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { credentialKey, type CredentialKey, type CredentialProvider, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { Provider } from '@earendil-works/pi-ai'
import { localAuth, ProviderLogin } from '../packages/accounts/login.ts'
import type { Context } from '@deepseek-ai/cordis'
import { designDirectory } from '../packages/accounts/design-directory.ts'
import { deepSeekDirectory } from '../packages/accounts/deepseek-directory.ts'
import { PlatformLogin, platformKey } from '../packages/accounts/deepseek.ts'
import { accountRecords, add, isolated, label, newProfile, planKey, remove, rename, saveNew, setOriginalName } from '../packages/accounts/store.ts'
import { planId } from '../packages/provider-chatgpt/contracts.ts'
import { canOmitName, codexId } from '../packages/accounts/contracts.ts'
import { accountUsage, codexUsage as queryCodex, UsageLoginRequired as CodexLoginRequired, parseUsage } from '../packages/accounts/usage.ts'
import type { Source } from '../packages/accounts/native.ts'

const codexUsage = (...args: [Parameters<typeof queryCodex>[0], Parameters<typeof queryCodex>[1], AbortSignal]) =>
  queryCodex(...args, '/backend-api/wham/usage')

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

test('one custom account per provider may omit its name, including the original and later renames', async () => {
  const { store } = memory()
  const source = { id: 'custom', custom: true as const, originalLabel: 'Personal' }
  assert(!canOmitName({ id: source.id }, [], source.id))
  assert(!canOmitName({ ...source, originalLabel: undefined }, []))
  assert(canOmitName(source, []))
  const row = newProfile(source.id, 'bound', 'Unnamed account')
  row.unnamed = true
  await saveNew(store, row, { type: 'api_key', key: 'fixture' })
  const { rows } = await accountRecords(store, [])
  assert.deepEqual(rows, [row])
  assert(!canOmitName(source, rows))
  assert(!canOmitName(source, rows, source.id))
  assert(canOmitName(source, rows, row.id))
  assert(canOmitName({ ...source, id: 'other' }, rows))
  const named = await rename(store, row, 'Work')
  assert(canOmitName(source, (await accountRecords(store, [])).rows, source.id))
  await rename(store, named, row.label, true)
  assert.deepEqual((await accountRecords(store, [])).rows, [row])
})

test('plan profiles require a grant and legacy placeholders do not reserve a name', async () => {
  const { store, data } = memory()
  const row = newProfile(planId, planId, 'Demo')
  await assert.rejects(saveNew(store, row))
  assert.equal(data.size, 0)
  data.set(credentialKey('openvulcan-accounts', row.id), { kind: 'grant',
    payload: { version: 1, provider: planId, binding: planId, name: row.label } })
  assert.deepEqual((await accountRecords(store, [])).rows, [])
  data.set(planKey(row.id), { kind: 'grant', payload: { registrations: [{ id: 'registered' }] } })
  assert.deepEqual((await accountRecords(store, [])).rows, [row])
})

test('usage selects explicit references, native records and isolated accounts without borrowing credentials', async t => {
  const { store, data } = memory()
  const record = credentialKey('llm-pi-ai', 'minimax-cn')
  data.set(record, { kind: 'api-key', key: 'native' })
  const source: Source = { id: 'minimax-cn', name: 'fixture', binding: 'bound', endpoint: 'https://api.minimaxi.com',
    config: {}, key: true, interactive: true, oauth: false, environment: 'MINIMAX_CN_API_KEY',
    usage: { providerId: 'minimax-cn', protocol: 'minimax.v1', path: '/v1/token_plan/remains',
      card: 'windows', bar: 'model', refreshSeconds: 300 } }
  const secrets = { ...store, resolve: async (name: string) => name === 'MISSING' ? undefined : { value: 'ref-' + name } } as Parameters<typeof accountUsage>[0]
  const alias = await add(store, source.id, source.binding, 'Extra', { type: 'api_key', key: 'extra' })
  const dispatched: string[] = []
  let changed = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.minimaxi.com/v1/token_plan/remains')
    assert.equal(init.redirect, 'error')
    dispatched.push(new Headers(init.headers).get('authorization')!)
    if (changed) data.set(record, { kind: 'api-key', key: 'replacement' })
    return Response.json({ base_resp: { status_code: 0 }, model_remains: [{ model_name: 'general',
      current_interval_total_count: 2, current_interval_usage_count: 1,
      current_weekly_total_count: 3, current_weekly_usage_count: 2 }] })
  })
  const query = (route: Source, profile?: typeof alias) => accountUsage(secrets, route, profile, new AbortController().signal)
  await query(source)
  await query({ ...source, reference: 'NAMED' })
  await assert.rejects(query({ ...source, reference: 'MISSING' }))
  await query({ ...source, reference: 'NAMED' }, alias)
  await assert.rejects(query(source, { ...alias, binding: 'other' }))
  await remove(store, alias.id)
  await assert.rejects(query(source, alias))
  data.delete(record)
  await query(source)
  assert.deepEqual(dispatched, ['Bearer native', 'Bearer ref-NAMED', 'Bearer extra', 'Bearer ref-MINIMAX_CN_API_KEY'])
  data.set(record, { kind: 'api-key', key: 'before' })
  changed = true
  await assert.rejects(query(source))
})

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

test('naming a native account persists a binding-scoped name, never a second credential or adapter', async () => {
  const { store, data } = memory()
  const source = { id: 'vendor', binding: 'trusted', name: 'Vendor', key: true, oauth: false, interactive: false }
  const hostKey = credentialKey('llm-pi-ai', source.id)
  const auth = { kind: 'api-key', key: 'native-secret' } as const
  data.set(hostKey, auth)
  const other = await add(store, source.id, source.binding, 'Work', { type: 'api_key', key: 'other-secret' })
  const before = new Map(data)
  assert.equal(await setOriginalName(store, source, '  个人  '), '个人')
  const first = await accountRecords(store, [source])
  assert.deepEqual(first.rows, [other])
  assert.equal(first.names.get(source.id), '个人')
  assert.equal((await accountRecords(store, [{ ...source, binding: 'other' }])).names.size, 0)
  assert.equal((await accountRecords(store, [])).names.size, 0)
  await assert.rejects(setOriginalName(store, source, ' '))
  await setOriginalName(store, source, 'Main')
  assert.equal((await accountRecords(store, [source])).names.get(source.id), 'Main')
  const added = [...data].filter(([id]) => !before.has(id))
  assert.equal(added.length, 1)
  assert(!JSON.stringify(added).includes('secret'))
  await setOriginalName(store, source, null)
  assert.deepEqual(data, before)
})

test('a native account with an equivalent previous binding stays usable without rewriting its grant', async () => {
  const { store, data } = memory()
  const source = { id: 'opencode-go', binding: 'current', legacyBinding: 'previous',
    name: 'Go', key: true, oauth: false, interactive: false }
  const row = await add(store, source.id, source.legacyBinding, 'Extra', { type: 'api_key', key: 'fixture' })
  await setOriginalName(store, { ...source, binding: source.legacyBinding }, 'Owner')
  const before = structuredClone(data)
  const current = await accountRecords(store, [source])
  assert.deepEqual(current.rows, [{ ...row, binding: source.binding }])
  assert.equal(current.names.get(source.id), 'Owner')
  const changed = await accountRecords(store, [{ ...source, binding: 'other', legacyBinding: undefined }])
  assert.deepEqual(changed.rows, [row])
  assert.equal(changed.names.size, 0)
  assert.deepEqual(data, before)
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
  assert.deepEqual((await accountRecords(store, [])).rows, [renamed, b])
  assert.deepEqual(await first.read(a.id), { type: 'api_key', key: 'rotated' })
  await remove(store, a.id)
  await assert.rejects(first.modify(a.id, async () => ({ type: 'api_key', key: 'late' })))
  assert.deepEqual((await accountRecords(store, [])).rows, [b])
  assert.deepEqual(await second.read(b.id), { type: 'api_key', key: 'second-key' })
  assert.equal(data.get(original), initial)
  assert.equal(await localAuth.env(), undefined)
  for (const invalid of ['', ' ', 'a\nb', 'x'.repeat(49), 90]) assert.throws(() => label(invalid))
})

test('empty profiles never occupy names, including OAuth, native and platform accounts', async () => {
  const { store, data } = memory()
  for (const provider of ['minimax', 'minimax-cn', 'stepfun-plan-cn', 'open-design-account', 'deepseek-account', codexId, 'anthropic', 'opencode-go']) {
    const row = newProfile(provider, 'binding', 'Work')
    data.set(credentialKey('openvulcan-accounts', row.id), {
      kind: 'grant', payload: { version: 1, provider, name: row.label, binding: row.binding },
    })
    await assert.rejects(add(store, provider, 'binding', 'Empty'))
  }
  const prior = new Map(data)
  assert.deepEqual((await accountRecords(store, [])).rows, [])
  assert.deepEqual(data, prior)
  const key = await add(store, 'minimax', 'binding', 'Work', { type: 'api_key', key: 'key' })
  const oauth = await add(store, 'minimax-cn', 'binding', 'Work',
    { type: 'oauth', region: 'minimax-cn', access: 'expired', refresh: 'refresh', expires: 1 })
  const platform = newProfile('deepseek-account', 'binding', 'Platform')
  data.set(platformKey(platform.id), { kind: 'grant', payload: { version: 1, token: 'fixture', issuer: 'https://platform.deepseek.com' } })
  await saveNew(store, platform)
  assert.deepEqual((await accountRecords(store, [])).rows, [key, oauth, platform])
})

test('device login saves only a completed grant and allows retry after denial or cancellation', async t => {
  const { store, data } = memory()
  const login = new ProviderLogin()
  let granted = false
  const expires = Date.now() + 60000
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/device/code')) return Response.json({
      state: new URLSearchParams(String(init.body)).get('state'), verification_uri: 'https://platform.minimaxi.com/login',
      user_code: 'TEST', interval: 1, expired_in: expires,
    })
    return Response.json(granted ? { status: 'success', access_token: 'access', refresh_token: 'refresh', expired_in: expires }
      : { status: 'denied' })
  })
  const begin = () => {
    const profile = newProfile('minimax-cn', 'binding', 'Work')
    const done = new Promise<void>(resolve => login.device(profile, async (auth, signal) => {
      await saveNew(store, profile, auth, signal)
    }, resolve))
    return { profile, done }
  }
  const denied = begin()
  assert.equal(login.challenge?.id, denied.profile.id)
  assert.equal(data.size, 0)
  await denied.done
  assert.equal(login.failed, denied.profile.id)
  assert.equal(data.size, 0)
  granted = true
  begin()
  login.cancel()
  assert.equal(data.size, 0)
  const retry = begin()
  await retry.done
  assert.equal(login.failed, undefined)
  assert.equal(login.challenge, undefined)
  assert.deepEqual((await accountRecords(store, [])).rows, [retry.profile])
  assert.equal((await isolated(store, retry.profile).read(retry.profile.id))?.type, 'oauth')
  assert.equal(data.size, 1)
})

test('interactive OAuth prompts are account- and step-scoped and never publish the reply', async () => {
  const { store } = memory()
  const account = await add(store, 'test', 'binding', 'Work', { type: 'api_key', key: 'before-login' })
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

  const row = newProfile('test', 'binding', 'Second')
  const challenge = () => login.challenge
  const start = () => new Promise<void>(resolve => {
    login.addProvider(row, provider, 'oauth', async (auth, signal) => {
      await saveNew(store, row, auth, signal)
    }, resolve)
  })
  void start()
  const stale = challenge()?.step
  assert(stale)
  login.cancel()
  const completed = start()
  const active = challenge()?.step
  assert(active && active !== stale)
  assert.deepEqual(challenge()?.addition, { provider: row.provider, label: row.label })
  assert.deepEqual((await accountRecords(store, [])).rows, [account])
  assert.throws(() => login.answer(row.id, stale, 'late'))
  login.answer(row.id, active, 'second-grant')
  assert.deepEqual(challenge()?.addition, { provider: row.provider, label: row.label })
  await completed
  assert.deepEqual((await accountRecords(store, [])).rows, [account, row])
  const next = await isolated(store, row).read(row.id)
  assert(next?.type === 'oauth' && next.access === 'second-grant')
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
  assert.equal(await one.credential('https://user@api.deepseek.com/models'), undefined)
  assert.equal(await one.credential('https://api.deepseek.com:9000/models'), undefined)
  await first?.reject?.()
  assert.equal(first?.revoked.aborted, true)
  assert.equal(await one.credential(url), undefined)
  assert.equal(second?.revoked.aborted, false)
  assert.deepEqual(data.get(main), grant('main'))
  assert.deepEqual(data.get(platformKey('two')), grant('second'))
})

test('OpenDesign records survive cache expiry and rename, never cross credentials', async t => {
  const { store } = memory()
  const row = await add(store, 'open-design', 'binding', 'Design', { type: 'api_key', key: 'design-fixture' })
  const read = (profile: typeof row, refresh = false) => designDirectory(store, profile, [], refresh)
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => {
    if (++requests > 1) throw new Error('offline')
    return Response.json({ data: [{ id: 'm', kind: 'chat', enabled: true,
      architecture: { input_modalities: ['text', 'audio'] } }] })
  })
  assert.equal((await read(row)).grants?.models.get('m'), 'chat')
  const renamed = await rename(store, row, 'Renamed')
  const later = Date.now() + 86_400_000
  t.mock.method(Date, 'now', () => later)
  const saved = (await read(renamed)).grants
  assert(saved && saved.withoutImage.has('m'))
  assert(saved.inputs.get('m')?.includes('audio'))
  assert.equal(requests, 1)
  assert.equal((await read(renamed, true)).failed, true)
  assert((await read(renamed)).grants?.models.has('m'))
  assert.equal(requests, 2)
  await isolated(store, renamed).modify(row.id, async () => ({ type: 'api_key', key: 'design-new-fixture' }))
  assert.equal((await read(renamed)).grants, undefined)
  assert.equal((await read(renamed)).grants, undefined)
  assert.equal(requests, 3)
})

test('DeepSeek additional accounts share discovery and keep the last successful directory offline', async t => {
  const { store } = memory()
  const ctx = { credentials: store, logger: { warn() {} } } as unknown as Context
  const row = await add(store, 'deepseek', 'binding', 'Example', { type: 'api_key', key: 'fixture' })
  let requests = 0
  let offline = false
  t.mock.method(globalThis, 'fetch', async () => {
    requests++
    if (offline) throw new Error('offline')
    return Response.json({ data: [{ id: 'model-' + requests }] })
  })
  const signal = new AbortController().signal
  const start = () => deepSeekDirectory(ctx, row, { url: 'https://example.invalid/models', timeoutMs: 1000 },
    async () => ({ headers: {}, revoked: signal }), signal, () => {})
  const cache = start()
  const list = async (c = cache) => (await c.view())?.listing?.entries.map(e => e.id)
  assert.deepEqual(await Promise.all([list(), list()]), [['model-1'], ['model-1']])
  offline = true
  assert.deepEqual(await list(start()), ['model-1'])
  assert.equal(requests, 1)
  assert.equal(await cache.refresh(), false)
  assert.deepEqual(await list(start()), ['model-1'])
  assert.equal(requests, 2)
  offline = false
  assert(await cache.refresh())
  assert.deepEqual(await list(start()), ['model-3'])
  assert.equal(requests, 3)
})

test('a late DeepSeek response cannot replace the listing for a new credential or revive a removed account', async t => {
  const { store } = memory()
  const ctx = { credentials: store, logger: { warn() {} } } as unknown as Context
  const previous = await add(store, 'deepseek', 'legacy', 'Example', { type: 'api_key', key: 'old' })
  const row = { ...previous, binding: 'current' }
  let begin!: () => void
  let complete!: (value: Response) => void
  const started = new Promise<void>(resolve => { begin = resolve })
  const reply = new Promise<Response>(resolve => { complete = resolve })
  let requests = 0
  t.mock.method(globalThis, 'fetch', async () => {
    if (++requests === 1) { begin(); return reply }
    return Response.json({ data: [{ id: 'new-model' }] })
  })
  const signal = new AbortController().signal
  const start = () => deepSeekDirectory(ctx, row, { url: 'https://example.invalid/models', timeoutMs: 2000 },
    async () => ({ headers: {}, revoked: signal }), signal, () => {}, previous.binding)
  const directory = start()
  const first = directory.view()
  await started
  await isolated(store, row).modify(row.id, async () => ({ type: 'api_key', key: 'new' }))
  directory.reset()
  assert.equal((await directory.view())?.listing?.entries[0]?.id, 'new-model')
  complete(Response.json({ data: [{ id: 'old-model' }] }))
  await first
  assert.equal((await start().view())?.listing?.entries[0]?.id, 'new-model')
  assert.equal(requests, 2)
  await remove(store, row.id)
  await assert.rejects(directory.refresh())
  assert.equal((await accountRecords(store, [])).rows.length, 0)
})
