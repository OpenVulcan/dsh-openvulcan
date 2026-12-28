import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseQuota } from '../packages/accounts/quota.ts'
import { platformQuota } from '../packages/accounts/deepseek.ts'
import { stepPlanCounts, UsageStore, walletLabel, windowFor } from '../packages/model-manager/usage-store.ts'
import type { DirectoryRemote } from '../packages/harness/directory.ts'
import type { UsageSpec } from '../packages/model-catalog/runtime.ts'

test('Step Plan shortens large credit counts without changing exact amounts or the percentage', () => {
  const w = { name: 'subscription', slot: 'billing', unit: 'credits', remaining: 93.91,
    amount: '7513088983', total: '8000000000' } as const
  assert.equal(stepPlanCounts(w), '7513.09M/8000M')
  assert.equal(stepPlanCounts({ ...w, amount: '0' }), '0M/8000M')
  assert.equal(stepPlanCounts({ ...w, amount: '1' }), '<0.01M/8000M')
  assert.equal(stepPlanCounts({ ...w, amount: '999999', total: '1000000' }), '1M/1M')
  assert.equal(stepPlanCounts({ ...w, amount: '90071992547409999999', total: '90071992547410000000' }), '90071992547410M/90071992547410M')
  assert.equal(stepPlanCounts({ ...w, amount: '1', total: '100' }), undefined)
  assert.equal(stepPlanCounts({ ...w, unit: 'requests' }), undefined)
  assert.equal(w.amount, '7513088983')
  assert.equal(w.remaining, 93.91)
})

const spec: UsageSpec = { providerId: 'minimax-cn', protocol: 'minimax.v1', path: '/v1/token_plan/remains',
  card: 'windows', bar: 'model', bucket: 'general', refreshSeconds: 300 }

test('MiniMax uses remaining counts and separates general, model, unavailable and unlimited windows', () => {
  const raw = { model_name: 'general', current_interval_total_count: 100, current_interval_usage_count: 90,
    current_weekly_total_count: 2000, current_weekly_usage_count: 1200, weekly_end_time: 1828944000000 }
  const parse = (...rows: unknown[]) => parseQuota('minimax.v1',
    JSON.stringify({ base_resp: { status_code: 0 }, model_remains: rows }))
  const quota = parse({ ...raw, model_name: 'video', current_interval_usage_count: 1 }, raw,
    { ...raw, model_name: 'test-model', current_weekly_status: 3, current_interval_remaining_percent: 89 })
  const selected = windowFor(quota, spec, 'new-model')
  assert.equal(selected?.remaining, 60)
  assert.equal(selected?.reset, raw.weekly_end_time)
  assert.equal(selected?.used, '800')
  assert.equal(windowFor(quota, spec, 'TEST-MODEL')?.remaining, 89)
  assert.equal(windowFor(parse({ ...raw, model_name: 'video' }), spec, 'new-model'), undefined)
  assert.equal(quota.windows.find(w => w.unlimited)?.amount, undefined)
  const unavailable = parse({ ...raw, current_interval_total_count: 0, current_interval_usage_count: 0,
    current_weekly_total_count: 0, current_weekly_usage_count: 0, current_interval_status: 3, current_weekly_status: 3 })
  assert(unavailable.windows.every(w => w.available === false && w.remaining === undefined))
  assert.throws(() => parse({ ...raw, current_interval_usage_count: 101 }))
  assert.throws(() => parseQuota('minimax.v1', '{"base_resp":{"status_code":1},"model_remains":[]}'))
})

test('balance cards retain signed and multiple currencies, exact arithmetic and UTC billing dates', () => {
  const deepseek = parseQuota('deepseek.v1', JSON.stringify({ is_available: true, balance_infos: [
    { currency: 'CNY', total_balance: '0.005' }, { currency: 'USD', total_balance: '19.00' },
  ] }))
  assert.deepEqual(deepseek.balances?.map(b => b.amount), ['0.005', '19.00'])
  assert.equal(deepseek.windows.length, 0)
  const balance = parseQuota('mimo-balance.v1',
    '{"object":"balance","is_available":false,"balance_infos":[{"currency":"USD","total_available":"-0.25"}]}')
  assert.equal(balance.balances?.[0]?.amount, '-0.25')
  assert.equal(balance.available, false)
  const router = parseQuota('openrouter.v1', '{"data":{"total_credits":51.4,"total_usage":50.000000000000001}}')
  assert.equal(router.balances?.[0]?.amount, '1.399999999999999')
  const plan = parseQuota('mimo-plan.v1', '{"object":"token_plan","plan_code":"pro","period":{"end_at":"2026-12-01 00:00:00"},"quota":{"total_credits":9007199254740995,"used_credits":2,"remaining_credits":9007199254740993}}')
  assert.equal(plan.windows[0]?.amount, '9007199254740993')
  assert.equal(plan.windows[0]?.reset, Date.UTC(2026, 11, 1))
  assert.throws(() => parseQuota('mimo-plan.v1', '{"object":"balance"}'))
  assert.throws(() => parseQuota('deepseek.v1', '{"is_available":true,"balance_infos":[]}'))
})

test('Go windows use microcents and Kimi supports nested and inline counters', () => {
  const meter = { limitMicroCents: '150000000', usedMicroCents: '100000001', resetsAt: null }
  const go = parseQuota('go.v1', JSON.stringify({ product: 'go-plus', access: { meters: {
    fiveHour: meter, week: { ...meter, usedMicroCents: '160000000' }, month: meter,
  } } }))
  assert.equal(go.windows.find(w => w.seconds === 18000)?.amount, '0.49999999')
  assert.equal(go.plan, 'OpenCode Go Plus')
  assert.equal(go.windows.find(w => w.slot === 'weekly')?.amount, '0')
  assert.equal(parseQuota('go.v1', 'null').available, false)
  const kimi = parseQuota('kimi.v1', JSON.stringify({ user: { membership: { level: 'LEVEL_BASIC' } },
    usage: { used: '1.25', limit: '10' }, limits: [
      { window: { duration: 5, timeUnit: 'HOURS' }, detail: { used: 2, limit: 8, resetAt: '2026-07-29T10:00:00Z' } },
      { remaining: '6', limit: '7', reset_time: '2026-07-29T10:00:00Z' },
    ] }))
  assert.equal(kimi.windows.find(w => w.slot === 'weekly')?.amount, '8.75')
  assert.equal(kimi.windows.find(w => w.seconds === 18000)?.remaining, 75)
  assert.equal(kimi.windows.filter(w => w.reset === Date.UTC(2026, 6, 29, 10)).length, 2)
})

test('bar and settings share one request, discard late data on credential changes, and isolate accounts', async t => {
  const store = new UsageStore()
  const hooks = new Map<string, (ns?: string) => void>()
  const off = store.attach({ $on(event: string, cb: (ns?: string) => void) {
    hooks.set(event, cb)
    return () => hooks.delete(event)
  } } as unknown as DirectoryRemote)
  t.after(off)
  let resolve!: (value: Response) => void
  const result = new Promise<Response>(done => { resolve = done })
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    calls.push(new Headers(init.headers).get('x-openvulcan-account')!)
    return calls.length === 1 ? result : Response.json({ plan: 'new', windows: [] })
  })
  const late = store.load('id', 'minimax-cn', spec)
  await store.load('id', 'minimax-cn', spec)
  await store.load('second', 'ov-account-other', spec, 'pi-ai')
  hooks.get('settings/document-updated')!('defaults')
  hooks.get('credentials/record-updated')!('openvulcan-account-names/minimax-cn')
  assert.equal(store.snapshot('second').data?.plan, 'new')
  await store.load('second', 'ov-account-other', spec)
  assert.deepEqual(calls, ['minimax-cn', 'ov-account-other'])
  hooks.get('settings/document-updated')!('pi-ai')
  assert(!store.snapshot('second').data)
  assert(store.snapshot('id').pending)
  hooks.get('credentials/record-updated')!()
  assert(!store.snapshot('second').data)
  await store.load('id', 'minimax-cn', spec)
  resolve(Response.json({ plan: 'old', windows: [] }))
  await late
  assert.equal(store.snapshot('id').data?.plan, 'new')
})

test('DSH account wallets keep precision, currency and the signed-in identity without account secrets', async () => {
  const getBalance = async () => ({
    status: 'ready' as const,
    value: [{ currency: 'CNY' as const, balance: '30.6299' }, { currency: 'USD' as const, balance: '0E-16' }],
    bonusWallets: [{ currency: 'CNY' as const, balance: '0' }, { currency: 'USD' as const, balance: '.001' }],
  })
  const quota = await platformQuota({ getBalance, getProfile: async () => ({
    status: 'ready', value: { name: 'Jane', contact: 'hidden-contact', id: null, avatarUrl: 'hidden-image' },
  }) })
  assert(quota)
  assert.equal(quota.accountName, 'Jane')
  assert.equal(JSON.stringify(quota).includes('hidden-'), false)
  assert.equal(walletLabel(quota.balances), '30.62 CNY · 0.00 USD')
  assert.equal(walletLabel(quota.bonusWallets), '<0.01 USD')
  assert.equal(walletLabel([{ currency: 'CNY', amount: '-1.235' }]), '-1.24 CNY')
  const withoutProfile = await platformQuota({ getBalance, getProfile: async () => ({ status: 'failed' }) })
  assert.equal(withoutProfile?.accountName, undefined)
  assert.deepEqual(withoutProfile?.balances, quota.balances)
  assert.equal(await platformQuota({ getBalance, getProfile: async () => null }), null)
  const getProfile = async () => ({ status: 'failed' as const })
  assert.equal(await platformQuota({ getBalance: async () => null, getProfile }), null)
  await assert.rejects(platformQuota({ getBalance: async () => ({ status: 'failed' }), getProfile }))
})
