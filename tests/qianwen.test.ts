import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { credentialKey, type CredentialKey, type CredentialProvider, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { qwenPersonal, qwenUsage } from '../packages/accounts/contracts.ts'
import { authorizeQwen, queryQwen, qwenQuota, qwenKey, QwenUsage, QwenGrantExpired, QwenPlanMissing } from '../packages/accounts/qianwen.ts'
import { qwenBinding } from '../packages/accounts/usage.ts'
import { add, isolated } from '../packages/accounts/store.ts'
import type { Source } from '../packages/accounts/native.ts'

const id = qwenUsage.providerId
const source: Source = { id, name: 'Qwen', binding: 'test', endpoint: 'https://token-plan.maas.qianwenaiapi.com',
  config: {}, tokenPlan: true, key: true, interactive: true, oauth: false }
const signal = new AbortController().signal
const now = Date.now()
const subscription = { status: 'VALID', startTime: now - 5000, endTime: now + 100000, specCode: 'lite' }
const grant = { access: 'management-only', expires: now + 3600000 }

function memory() {
  const records = new Map<CredentialKey, CredentialRecord>()
  const store = {
    async listRecords() { return Array.from(records, ([key, record]) => ({ key, kind: record.kind })) },
    async readRecord(key) { return records.get(key) },
    async deleteRecord(key) { records.delete(key) },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key))
      if (next) records.set(key, next)
      return records.get(key)
    },
    async resolve() { return undefined },
  } satisfies Pick<CredentialProvider, 'listRecords' | 'readRecord' | 'deleteRecord' | 'modifyRecord' | 'resolve'>
  return { records, store }
}

test('only the official Chinese individual profile accepts management authorization', () => {
  assert(qwenPersonal(source))
  for (const patch of [{ id: 'qwen-token-plan-cn' }, { id: 'qwen-token-plan-individual' }, { tokenPlan: undefined },
    { endpoint: 'https://token-plan.maas.qianwenaiapi.com.invalid' }, { endpoint: 'https://token-plan.cn-beijing.maas.aliyuncs.com' }]) {
    assert(!qwenPersonal({ ...source, ...patch }))
  }
})

test('personal usage displays reported periods and never treats standard credits as the current balance', () => {
  const quota = qwenQuota(subscription, { per1MonthPercentage: .1234, per1MonthResetTime: now + 10000,
    per5HourPercentage: 0, per1WeekPercentage: 1 }, { lite: { monthly: 20000 } })
  assert.equal(quota.planExpires, subscription.endTime)
  assert.equal(quota.windows.find(w => w.slot === 'monthly')?.remaining, 87.66)
  assert.equal(quota.windows.find(w => w.slot === 'weekly')?.remaining, 0)
  assert.equal(quota.windows.find(w => w.slot === 'rolling')?.remaining, 100)
  assert.equal(quota.windows.find(w => w.slot === 'monthly')?.standardCredits, 20000)
  assert(quota.windows.every(w => w.amount === undefined && w.total === undefined))
  assert.equal(qwenQuota(subscription, { per1WeekPercentage: .25 }, undefined).windows.length, 1)
  for (const bad of [undefined, {}, { status: 'EXPIRED' }, { ...subscription, endTime: now - 1 }]) {
    assert.throws(() => qwenQuota(bad, {}, {}), QwenPlanMissing)
  }
  for (const ratio of [undefined, null, NaN, -1, 1.01, '0', true]) {
    assert.throws(() => qwenQuota(subscription, { per1MonthPercentage: ratio }, {}))
  }
  assert.throws(() => qwenQuota(subscription, { per1WeekPercentage: 0, per1WeekResetTime: 'invalid' }, {}))
})

test('device flow never opens an untrusted URL, including userinfo and lookalike origins', async t => {
  let url = ''
  t.mock.method(globalThis, 'fetch', async () => Response.json({ Success: true, Data: {
    Token: 'private', Interval: 1, ExpiresIn: 60, VerificationUrl: url,
  } }))
  let presented = false
  for (url of ['https://account.qianwenai.com.bad.tld/', 'https://foo@account.qianwenai.com/', 'http://account.qianwenai.com/']) {
    await assert.rejects(authorizeQwen(signal, () => { presented = true }))
  }
  assert.equal(presented, false)
})

test('grant is isolated by account and inference key across restarts, expiry, cancellation and key replacement', async t => {
  const { store, records } = memory()
  const native = credentialKey('llm-pi-ai', id)
  records.set(native, { kind: 'api-key', key: 'native' })
  const row = await add(store, id, source.binding, 'other', { type: 'api_key', key: 'extra' })
  const a = () => qwenBinding(store, source, undefined, signal)
  const b = () => qwenBinding(store, source, row, signal)
  assert.notEqual(await a(), await b())
  const usage = new QwenUsage(store)
  const quota = qwenQuota(subscription, { per1MonthPercentage: .5 }, {})
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (_url: URL, init: RequestInit) => {
    calls++
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer management-only')
    return new Response(null, { status: 401 })
  })
  await assert.rejects(usage.save(id, await a(), grant, quota, AbortSignal.abort()))
  assert(!records.has(qwenKey(id)))
  await usage.save(id, await a(), grant, quota, signal)
  assert.equal(await usage.read(row.id, b, signal), undefined)
  assert.deepEqual(await usage.read(id, a, signal), quota)
  await usage.save(row.id, await b(), grant, quota, signal)
  await isolated(store, row).modify(row.id, async () => ({ type: 'api_key', key: 'new-key' }))
  assert.equal(await usage.read(row.id, b, signal), undefined)
  assert(!JSON.stringify(records.get(qwenKey(row.id))).includes('extra'))
  assert.equal(calls, 0)
  await assert.rejects(new QwenUsage(store).read(id, a, signal), QwenGrantExpired)
  await assert.rejects(queryQwen({ ...grant, expires: 1 }, signal), QwenGrantExpired)
  assert.equal(calls, 1)
  assert.deepEqual(records.get(native), { kind: 'api-key', key: 'native' })
})
