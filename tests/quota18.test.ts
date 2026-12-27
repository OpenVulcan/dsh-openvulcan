import assert from 'node:assert/strict'
import { test } from 'node:test'
import { credentialKey, type CredentialKey, type CredentialProvider, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { parseQuota } from '../packages/accounts/quota.ts'
import { openDesignQuota } from '../packages/accounts/extended-quota.ts'
import { accountUsage, UsageLoginRequired } from '../packages/accounts/usage.ts'
import { queryCommandCodeUsage, queryOpenDesignUsage } from '../packages/accounts/provider-usage.ts'
import type { Source } from '../packages/accounts/native.ts'
import { add } from '../packages/accounts/store.ts'

const scope = { workspaceId: 'space/with?opaque', workspaceMemberId: 'member' }
const window = { policyId: 'rolling', durationSeconds: 18000, resetMode: 'activity_triggered',
  usedCredits: '10000000000000000001', limitCredits: '10000000000000000000', remainingCredits: '0',
  windowStart: null, resetsAt: null }
const preflight = () => ({ schemaVersion: 1, ...scope, modelId: null, balanceUsd: '-0.005',
  codingPlan: { workspaceId: scope.workspaceId, eligible: true, tier: 'go', windows: [window] } })

test('StepFun preserves exact grant quantities and independent reset and expiry dates', () => {
  const input = { schema_version: 1, observed_at_ms: 1800000000000,
    plan: { state: 'known', name: 'Regional Plan' }, quota: { state: 'known', allowed: true,
      credit_buckets: [{ type: 'paid', total: '90071992547409931', remaining: '90071992547409930',
        resets_at_ms: 1800000001000, expires_at_ms: 1800000002000 },
      { type: 'bonus', total: '100', remaining: '0' }] } }
  const parse = () => parseQuota('stepfun.v1', JSON.stringify(input))
  const quota = parse()
  assert.equal(quota.observed, input.observed_at_ms)
  assert.deepEqual(quota.windows.map(w => [w.name, w.used, w.reset, w.expires]), [
    ['paid', '1', 1800000001000, 1800000002000], ['bonus', '100', undefined, undefined],
  ])
  input.quota.credit_buckets[0]!.remaining = '90071992547409932'
  assert.throws(parse)
  input.schema_version = 2
  assert.throws(parse)
})

test('NODEAI keeps its reported unit and signed wallet while refusing restricted-key quotas', () => {
  const input = { isValid: true, mode: 'unrestricted', balance: -0.00025, unit: 'CNY' }
  assert.deepEqual(parseQuota('nodeai.v1', JSON.stringify(input)).balances, [{ amount: '-0.00025', currency: 'CNY' }])
  for (const mode of ['limited', 'subscription']) {
    assert.throws(() => parseQuota('nodeai.v1', JSON.stringify({ ...input, mode })))
  }
  assert.throws(() => parseQuota('nodeai.v1', '{"isValid":true,"mode":"unrestricted","unit":"USD"}'))
})

test('Tavily keeps plan, key and paygo counters separate and distinguishes missing limits', () => {
  const input = { account: { current_plan: 'Developer', plan_usage: 20, plan_limit: 100,
    paygo_usage: 2, paygo_limit: null, search_usage: 19, extract_usage: 3 },
  key: { usage: 8, limit: null, search_usage: 5, extract_usage: 3 } }
  const quota = parseQuota('tavily.v1', JSON.stringify(input))
  assert.equal(quota.windows.find(w => w.name === 'Account plan')?.amount, '80')
  assert.equal(quota.windows.find(w => w.name === 'Pay as you go')?.unlimited, true)
  assert.equal(quota.windows.find(w => w.name === 'API key')?.unlimited, false)
  assert.equal(quota.windows.find(w => w.name === 'API key')?.total, undefined)
  input.account.plan_usage = 101
  assert.throws(() => parseQuota('tavily.v1', JSON.stringify(input)))
})

test('CommandCode scopes all reads to the authenticated org and preserves fractional requests', async () => {
  const calls: URL[] = []
  const org = 'org&foreign=x'
  const quota = await queryCommandCodeUsage(async url => {
    calls.push(url)
    assert.equal(url.origin, 'https://api.commandcode.ai')
    if (url.pathname === '/alpha/whoami') return JSON.stringify({ success: true, user: { id: 'owner' }, org: { id: org } })
    assert.equal(url.searchParams.get('orgId'), org)
    if (url.pathname.endsWith('/credits')) return '{"credits":{"belowThreshold":false,"monthlyCredits":70,"purchasedCredits":2.5,"freeCredits":0.25},"windowLimits":{"limited":true,"fiveHour":{"used":0.0127491583,"cap":14,"exceeded":false,"resetAt":1800000000000}}}'
    if (url.pathname.endsWith('/subscriptions')) return JSON.stringify({ success: true,
      data: { status: 'active', planId: 'individual-goat', currentPeriodStart: '2026-01-01T00:00:00Z', currentPeriodEnd: '2026-02-01T00:00:00Z' } })
    assert.equal(url.pathname, '/alpha/usage/summary')
    assert.equal(url.searchParams.get('since'), '2026-01-01T00:00:00Z')
    return '{"totalCost":7,"totalMonthlyCredits":5,"totalPurchasedCredits":1.25,"totalFreeCredits":0.75}'
  })
  assert.equal(calls.length, 4)
  assert.equal(quota.balances?.[0]?.amount, '72.75')
  assert.equal(quota.windows.find(w => w.slot === 'primary')?.amount, '13.9872508417')
})

test('OpenDesign checks member and workspace binding and treats credits separately from wallet money', async () => {
  const quota = await queryOpenDesignUsage(async url => {
    assert.equal(url.origin, 'https://amr-api.open-design.ai')
    if (url.pathname.endsWith('/wallet/balance')) return JSON.stringify(scope)
    assert.equal(url.pathname, '/api/v1/workspaces/space%2Fwith%3Fopaque/billing/preflight')
    return JSON.stringify(preflight())
  })
  assert.equal(quota.windows[0]?.used, window.usedCredits)
  assert.equal(quota.windows[0]?.remaining, 0)
  assert.equal(quota.windows[0]?.reset, undefined)
  assert.equal(quota.balances?.[0]?.amount, '-0.005')
  for (const patch of [{ workspaceId: 'foreign' }, { workspaceMemberId: 'foreign' }, { modelId: 'model' }]) {
    assert.throws(() => openDesignQuota(scope, JSON.stringify({ ...preflight(), ...patch })))
  }
  assert.throws(() => openDesignQuota(scope, JSON.stringify({ ...preflight(), codingPlan: {
    ...preflight().codingPlan, windows: [window, window],
  } })))
})

function storeForTest() {
  const data = new Map<CredentialKey, CredentialRecord>()
  const store = {
    async listRecords() { return Array.from(data, ([key, record]) => ({ key, kind: record.kind })) },
    async readRecord(key) { return data.get(key) },
    async modifyRecord(key, update) { const next = await update(data.get(key)); if (next) data.set(key, next); return next },
    async deleteRecord(key) { data.delete(key) },
    async resolve() { return undefined },
  } satisfies Pick<CredentialProvider, 'listRecords' | 'readRecord' | 'modifyRecord' | 'deleteRecord' | 'resolve'>
  return { store, data }
}

test('OpenDesign wallet uses the selected control grant, refusing runtime API keys and late identity changes', async t => {
  const source: Source = { id: 'open-design-account', name: 'OpenDesign account', binding: 'bound',
    endpoint: 'https://amr-link.open-design.ai', config: {}, key: false, interactive: true, oauth: true,
    usage: { providerId: 'open-design-account', protocol: 'open-design.v1', path: '/api/v1/wallet/balance',
      card: 'windows', bar: 'tightest', refreshSeconds: 300 } }
  const { store, data } = storeForTest()
  const key = credentialKey('llm-pi-ai', source.id)
  data.set(key, { kind: 'api-key', key: 'runtime-only' })
  const requests: string[] = []
  let changed = false
  t.mock.method(globalThis, 'fetch', async (target: string, init: RequestInit) => {
    assert.equal(new URL(target).origin, 'https://amr-api.open-design.ai')
    assert.equal(init.redirect, 'error')
    requests.push(new Headers(init.headers).get('authorization')!)
    if (changed) data.set(key, { kind: 'api-key', key: 'new-owner' })
    return Response.json(target.endsWith('/wallet/balance') ? scope : preflight())
  })
  const query = () => accountUsage(store, source, undefined, new AbortController().signal)
  await assert.rejects(query, UsageLoginRequired)
  assert.equal(requests.length, 0)
  const auth = { type: 'oauth' as const, access: 'runtime', refresh: '', controlKey: 'control',
    expires: Number.MAX_SAFE_INTEGER, userId: 'owner', email: 'owner@example.invalid' }
  data.set(key, { kind: 'grant', payload: auth })
  await query()
  assert.deepEqual(requests, ['Bearer control', 'Bearer control'])
  const extra = await add(store, source.id, source.binding, 'Second', { ...auth, controlKey: 'second-control' })
  await accountUsage(store, source, extra, new AbortController().signal)
  assert.deepEqual(requests.slice(-2), ['Bearer second-control', 'Bearer second-control'])
  changed = true
  await assert.rejects(query, UsageLoginRequired)
  await assert.rejects(() => accountUsage(store, { ...source, endpoint: 'https://foreign.invalid' },
    extra, new AbortController().signal), UsageLoginRequired)
})

test('regional plan queries pin the account origin and do not borrow another region credential', async t => {
  const source: Source = { id: 'stepfun-plan-cn', name: 'StepFun', binding: 'cn', config: {},
    endpoint: 'https://api.stepfun.com', key: true, interactive: true, oauth: false,
    usage: { providerId: 'stepfun-plan-cn', protocol: 'stepfun.v1', path: '/step_plan/v1/usage',
      card: 'windows', bar: 'tightest', refreshSeconds: 300 } }
  const { store, data } = storeForTest()
  data.set(credentialKey('llm-pi-ai', source.id), { kind: 'api-key', key: 'domestic' })
  let count = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    count++
    assert.equal(url, 'https://api.stepfun.com/step_plan/v1/usage')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer domestic')
    return Response.json({ schema_version: 1, observed_at_ms: 1800000000000,
      plan: { state: 'known', name: 'Step Plan' }, quota: { state: 'known', allowed: false, credit_buckets: [] } })
  })
  await accountUsage(store, source, undefined, new AbortController().signal)
  await assert.rejects(() => accountUsage(store, { ...source, endpoint: 'https://api.stepfun.ai' },
    undefined, new AbortController().signal), UsageLoginRequired)
  assert.equal(count, 1)
})
