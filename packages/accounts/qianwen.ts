import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { credentialKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { object } from '../provider-chatgpt/protocol.ts'
import type { Quota } from './contracts.ts'
import { deviceResponse } from './device-response.ts'

const region = 'cn-beijing'
const commodityCode = 'sfm_tokenplansolo_public_cn'
const tiers = new Map([['lite', 'Lite'], ['essential', 'Essential'], ['standard', 'Standard'], ['pro', 'Pro']])
const timeout = 15_000
export const qwenKey = (id: string) => credentialKey('openvulcan-qianwen-usage', id)
export class QwenPlanMissing extends Error {}
export class QwenGrantExpired extends Error {}
type Store = Pick<CredentialProvider, 'readRecord' | 'modifyRecord'>
type Grant = { access: string; expires: number }

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid Qianwen response.')
}
function secret(value: unknown): value is string {
  return typeof value === 'string' && !!value && !/[\s\x00-\x1f\x7f]/.test(value)
}
function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && Number.isFinite(new Date(value).getTime())
}

// All requests stay on fixed hosts. No URL, upstream error or token is returned to the client.
// 只访问固定域名。请求地址、上游错误和令牌均不回传客户端。
async function post(url: URL | string, signal: AbortSignal, headers?: Record<string, string>, body?: string) {
  const response = await fetch(url, { method: 'POST', headers, body, signal, cache: 'no-store', redirect: 'error' })
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel()
    throw new QwenGrantExpired()
  }
  return deviceResponse(response)
}

export async function authorizeQwen(signal: AbortSignal, present: (url: string) => void): Promise<Grant> {
  const client_id = randomUUID()
  const verifier = randomBytes(32).toString('base64url')
  function device(action: 'code' | 'token', fields: Record<string, string>, active: AbortSignal) {
    const url = new URL('/cli/device/' + action, 'https://t.qianwenai.com')
    url.search = new URLSearchParams({ client_id, ...fields }).toString()
    return post(url, AbortSignal.any([active, AbortSignal.timeout(timeout)]))
  }
  const start = await device('code', {
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
  }, signal)
  check(start.Success === true && object(start.Data))
  const { Token, VerificationUrl, ExpiresIn, Interval } = start.Data
  const link = typeof VerificationUrl === 'string' && URL.parse(VerificationUrl)
  check(link && link.origin === 'https://account.qianwenai.com' && !link.username && !link.password && secret(Token))
  check(typeof ExpiresIn === 'number' && Number.isInteger(ExpiresIn) && ExpiresIn > 0 && ExpiresIn <= 600)
  check(typeof Interval === 'number' && Number.isInteger(Interval) && Interval > 0 && Interval <= 60)
  const active = AbortSignal.any([signal, AbortSignal.timeout(ExpiresIn * 1000)])
  active.throwIfAborted()
  present(link.href)
  let interval = Interval * 1000
  for (;;) {
    await sleep(interval, undefined, { signal: active }).catch(() => active.throwIfAborted())
    const reply = await device('token', { token: Token, code_verifier: verifier }, active)
    const data = object(reply.Data) ? reply.Data : undefined
    const status = data?.Status ?? reply.status
    check(typeof status === 'string' && reply.Success !== false)
    switch (status.toLowerCase()) {
      case 'authorization_pending': continue
      case 'slow_down': interval += 5000; continue
      case 'expired_token': throw new DOMException('Device login expired.', 'TimeoutError')
      case 'complete': break
      default: throw new Error('Qianwen login declined.')
    }
    const credentials = data?.Credentials
    const legacy = object(reply.credentials) ? reply.credentials : undefined
    const access = object(credentials) ? credentials.AccessToken : legacy?.access_token
    const expiry = object(credentials) ? credentials.ExpireTime : legacy?.expire_time
    check(secret(access) && typeof expiry === 'string' && Date.parse(expiry) > Date.now())
    return { access, expires: Date.parse(expiry) }
  }
}

function unwrap(result: Record<string, unknown>) {
  check(result.code === '200' && result.successResponse === true && object(result.data) && result.data.success === true)
  const gateway = result.data.DataV2
  check(object(gateway) && Array.isArray(gateway.ret) && typeof gateway.ret[0] === 'string' &&
    gateway.ret[0].startsWith('SUCCESS::') && object(gateway.data) && gateway.data.success === true && gateway.data.code === 'SUCCESS')
  return gateway.data.data
}

export function qwenQuota(subscription: unknown, usage: unknown, config: unknown, observed = Date.now()): Quota {
  if (subscription == null || (object(subscription) && (!Object.keys(subscription).length ||
    (typeof subscription.status === 'string' && subscription.status !== 'VALID')))) throw new QwenPlanMissing()
  check(object(subscription) && subscription.status === 'VALID' && typeof subscription.specCode === 'string' &&
    (subscription.commodityCode === undefined || subscription.commodityCode === commodityCode))
  const { specCode, startTime, endTime } = subscription
  const plan = tiers.get(specCode)
  check(plan && timestamp(startTime) && timestamp(endTime) && startTime < endTime)
  if (startTime > observed || endTime <= observed) throw new QwenPlanMissing()
  check(object(usage))
  const windows: Quota['windows'] = []
  const tier = object(config) ? config[specCode] : undefined
  for (const [key, slot, seconds] of [['per1Month', 'monthly'], ['per1Week', 'weekly'], ['per5Hour', 'rolling', 18000]] as const) {
    const ratio = usage[key + 'Percentage']
    if (ratio == null) continue
    const reset = usage[key + 'ResetTime']
    check(typeof ratio === 'number' && ratio >= 0 && ratio <= 1 && (reset == null || timestamp(reset)))
    // Tier credits may differ from the prorated entitlement. Never infer a balance from the ratio.
    // 升级折算后实际额度可能与档位不同，不能用比例反推余额。
    const limit = object(tier) ? tier[slot] : undefined
    windows.push({ name: '', slot, seconds, remaining: Math.round((1 - ratio) * 10000) / 100,
      reset: reset ?? undefined, standardCredits: typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? limit : undefined })
  }
  check(windows.length)
  return { plan, planExpires: endTime, windows, observed }
}

export async function queryQwen(grant: Grant, signal: AbortSignal) {
  if (!secret(grant.access) || !timestamp(grant.expires) || grant.expires <= Date.now()) throw new QwenGrantExpired()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  const result = await post('https://cli.qianwenai.com/data/v2/api.json', deadline,
    { Authorization: 'Bearer ' + grant.access, 'Content-Type': 'application/json' },
    JSON.stringify({ product: 'ModelStudioRegional', action: 'GenerateCLIAccessToken', region, params: {}, version: '2026-02-10' }))
  check(result.code === '200' && result.successResponse === true && object(result.data))
  const token = result.data.cliAccessToken
  check(secret(token) && token !== grant.access)
  async function read(operation: 'subscription' | 'usage' | 'quota-config') {
    const api = 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/' + operation
    const url = new URL('https://cs-data.qianwenai.com/cli/api.json')
    url.search = new URLSearchParams({ action: 'BroadScopeAspnGateway', product: 'sfm_bailian', api }).toString()
    const params = JSON.stringify({ Api: api, V: '1.0', Data: {
      ...(operation === 'subscription' && { commodityCode }),
      cornerstoneParam: { protocol: 'V2', console: 'ONE_CONSOLE', productCode: 'p_efm', switchUserType: 3, consoleSite: 'QIANWENAI' },
    } })
    return unwrap(await post(url, deadline, { Authorization: 'Bearer ' + token,
      'Content-Type': 'application/x-www-form-urlencoded' }, new URLSearchParams({ params, region }).toString()))
  }
  const [subscription, usage, config] = await Promise.all([read('subscription'), read('usage'), read('quota-config')])
  return qwenQuota(subscription, usage, config)
}

// Commit only a verified account. Store the first observation with the grant to avoid a duplicate
// network query when DSH invalidates its usage cache on the credential write.
// 先查到有效套餐再保存授权。凭据变更会清空界面缓存，首份观测仅在内存中供下一次读取。
export class QwenUsage {
  private initial = new Map<string, { revision: string; quota: Quota }>()
  constructor(private store: Store) {}

  async save(id: string, binding: string, grant: Grant, quota: Quota, signal: AbortSignal) {
    const revision = randomUUID()
    this.initial.set(id, { revision, quota })
    try {
      await this.store.modifyRecord(qwenKey(id), async () => {
        signal.throwIfAborted()
        if (grant.expires <= Date.now()) throw new QwenGrantExpired()
        return { kind: 'grant', payload: { version: 1, revision, binding, access: grant.access, expires: grant.expires } }
      })
    } catch (error) {
      this.initial.delete(id)
      throw error
    }
  }

  async read(id: string, binding: () => Promise<string>, signal: AbortSignal) {
    const current = async () => {
      const record = await this.store.readRecord(qwenKey(id))
      if (!record) return
      check(record.kind === 'grant' && object(record.payload))
      const { version, revision, binding: expected, access, expires } = record.payload
      check(version === 1 && secret(revision) && secret(access) && timestamp(expires))
      if (expected !== await binding()) return
      if (expires <= Date.now()) throw new QwenGrantExpired()
      return { access, expires, revision }
    }
    const grant = await current()
    if (!grant) return
    const first = this.initial.get(id)
    this.initial.delete(id)
    if (first?.revision === grant.revision && Date.now() - first.quota.observed < timeout) return first.quota
    const quota = await queryQwen(grant, signal)
    if ((await current())?.revision !== grant.revision) return
    return quota
  }
}
