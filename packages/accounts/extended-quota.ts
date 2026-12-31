import type { Quota } from './contracts.ts'
import { object } from '../provider-chatgpt/protocol.ts'

type Window = Quota['windows'][number]
export function usageObject(value: unknown): Record<string, unknown> {
  if (!object(value)) throw new Error('Invalid account usage response.')
  return value
}
function check(value: unknown): asserts value {
  if (!value) throw new Error('Invalid account usage response.')
}
function label(value: unknown) {
  check(typeof value === 'string' && value.trim().length > 0 && value.length <= 128 && !/[\x00-\x1f]/.test(value))
  return value.trim()
}
function decimal(value: unknown, signed = false) {
  check(typeof value === 'string' && value.length <= 128 && (signed ? /^-?\d+(\.\d+)?$/ : /^\d+(\.\d+)?$/).test(value))
  return value
}
function integer(value: unknown) {
  const n = decimal(value)
  check(!n.includes('.'))
  return n
}
function format(n: bigint, scale: number) {
  const digits = n.toString().padStart(scale + 1, '0')
  return scale ? (digits.slice(0, -scale) + '.' + digits.slice(-scale)).replace(/\.?0+$/, '') : digits
}
function arithmetic(a: string, b: string, subtract = false) {
  const places = (n: string) => n.split('.')[1]?.length ?? 0
  const scale = Math.max(places(a), places(b))
  const units = (n: string) => BigInt(n.replace('.', '') + '0'.repeat(scale - places(n)))
  const value = units(a) + units(b) * (subtract ? -1n : 1n)
  check(value >= 0n)
  return format(value, scale)
}
function percentage(amount: string, total: string) {
  const ratio = Number(amount) / Number(total)
  return Number(total) > 0 && Number.isFinite(ratio) ? Math.round(ratio * 10000) / 100 : undefined
}
function timestamp(value: unknown, unix = false) {
  if (value == null || value === '0' || value === '') return
  const text = label(value)
  check(unix ? /^\d+$/.test(text) : /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(text))
  const n = unix && /^\d+$/.test(text) ? Number(text) : Date.parse(text)
  check(Number.isSafeInteger(n) && n > 0 && Number.isFinite(new Date(n).getTime()))
  return n
}
function meter(w: Window) {
  if (w.amount !== undefined && w.total !== undefined) {
    arithmetic(w.total, w.amount, true)
    w.remaining = percentage(w.amount, w.total)
  }
  return w
}

// Numeric tokens retain their decimal spelling before any arithmetic or formatting.
// 数值先保留原始十进制文本，再进行计算和展示。
export function usageJSON(body: string): unknown {
  return JSON.parse(body, (_key: string, value: unknown, context?: { source?: string }) =>
    typeof value === 'number' ? context?.source : value)
}

function stepfun(data: Record<string, unknown>, quota: Quota) {
  const plan = usageObject(data.plan)
  const current = usageObject(data.quota)
  const partial = current.state === 'partial' && plan.family === 'token' && current.credit_buckets === null
  check(data.schema_version === '1' && plan.state === 'known' && typeof current.allowed === 'boolean' &&
    (plan.family === undefined || typeof plan.family === 'string' && ['coding', 'token', 'none'].includes(plan.family)) &&
    (partial || current.state === 'known' && Array.isArray(current.credit_buckets) && current.credit_buckets.length <= 256))
  if (plan.name !== null) quota.plan = label(plan.name)
  quota.available = current.allowed
  const observed = timestamp(data.observed_at_ms, true)
  check(observed !== undefined)
  quota.observed = observed
  if (plan.family === 'coding') {
    check(Array.isArray(current.windows) && current.windows.length === 2 &&
      Array.isArray(current.credit_buckets) && !current.credit_buckets.length)
    const seen = new Set<string>()
    quota.windows = current.windows.map(value => {
      const w = usageObject(value)
      const name = label(w.id)
      check((name === 'five_hour' || name === 'weekly') && !seen.has(name) && typeof w.limited === 'boolean')
      seen.add(name)
      const used = w.limited ? Number(decimal(w.used_percent)) : undefined
      check(used === undefined ? w.used_percent === null : used <= 100)
      return { name, slot: name === 'weekly' ? 'weekly' : 'primary', unlimited: !w.limited,
        remaining: used === undefined ? undefined : Math.round((100 - used) * 100) / 100,
        reset: timestamp(w.resets_at_ms, true) }
    })
    return
  }
  check(current.windows === undefined || Array.isArray(current.windows) && current.windows.length === 0)
  if (partial) { quota.partial = true; return }
  check(Array.isArray(current.credit_buckets) && (plan.family !== 'none' || !current.allowed && !current.credit_buckets.length))
  quota.windows = current.credit_buckets.map(value => {
    const bucket = usageObject(value)
    const total = integer(bucket.total)
    const amount = integer(bucket.remaining)
    return meter({ name: label(bucket.type), slot: 'billing', total, amount,
      used: arithmetic(total, amount, true), unit: 'credits',
      reset: timestamp(bucket.resets_at_ms, true), expires: timestamp(bucket.expires_at_ms, true) })
  })
}

function tavily(data: Record<string, unknown>, quota: Quota) {
  const account = usageObject(data.account)
  const key = usageObject(data.key)
  quota.plan = label(account.current_plan)
  function add(name: string, usedValue: unknown, limitValue: unknown, unlimited = false) {
    const used = integer(usedValue)
    const total = limitValue == null ? undefined : integer(limitValue)
    quota.windows.push(meter({ name, slot: 'billing', unit: 'credits', used, total,
      amount: total === undefined ? undefined : arithmetic(total, used, true), unlimited }))
  }
  add('Account plan', account.plan_usage, account.plan_limit)
  add('Pay as you go', account.paygo_usage, account.paygo_limit, account.paygo_limit == null)
  add('API key', key.usage, key.limit)
  add('Key search', key.search_usage, undefined)
  add('Key extract', key.extract_usage, undefined)
  add('Account search', account.search_usage, undefined)
  add('Account extract', account.extract_usage, undefined)
}

function commandcode(data: Record<string, unknown>, quota: Quota) {
  const subscription = usageObject(data.subscription)
  check(subscription.success === true)
  const sub = subscription.data === null ? undefined : usageObject(subscription.data)
  const response = usageObject(data.credits)
  const credits = usageObject(response.credits)
  const limits = usageObject(response.windowLimits)
  const summary = usageObject(data.summary)
  check(typeof credits.belowThreshold === 'boolean' && typeof limits.limited === 'boolean')
  decimal(summary.totalCost)
  let balance = '0'
  for (const [name, field, consumed] of [
    ['Monthly credits', 'monthlyCredits', 'totalMonthlyCredits'],
    ['Purchased credits', 'purchasedCredits', 'totalPurchasedCredits'],
    ['Free credits', 'freeCredits', 'totalFreeCredits'],
  ]) {
    const amount = decimal(credits[field!])
    const used = decimal(summary[consumed!])
    balance = arithmetic(balance, amount)
    quota.windows.push(meter({ name: name!, slot: 'billing', unit: 'USD', amount, used,
      total: arithmetic(amount, used), reset: field === 'monthlyCredits' ? timestamp(sub?.currentPeriodEnd) : undefined }))
  }
  quota.balances = [{ currency: 'USD', amount: balance }]
  quota.plan = sub && ['active', 'trialing', 'past_due'].includes(label(sub.status)) ? label(sub.planId) : 'CommandCode'
  if (!limits.limited) return
  for (const [field, name, slot, seconds] of [
    ['fiveHour', '5-hour requests', 'primary', 18000], ['weekly', 'Weekly requests', 'weekly', 604800],
  ] as const) {
    if (limits[field] == null) continue
    const w = usageObject(limits[field])
    const used = decimal(w.used)
    const total = integer(w.cap)
    check(typeof w.exceeded === 'boolean')
    let amount: string
    try { amount = arithmetic(total, used, true) }
    catch { check(w.exceeded); amount = '0' }
    quota.windows.push(meter({ name, slot, seconds, unit: 'requests', total, used, amount,
      reset: timestamp(w.resetAt, true), available: !w.exceeded }))
  }
}

export function parseExtendedQuota(protocol: string, body: string): Quota | undefined {
  if (!['stepfun.v1', 'tavily.v1', 'commandcode.v1'].includes(protocol)) return
  const data = usageObject(usageJSON(body))
  const quota: Quota = { observed: Date.now(), windows: [] }
  if (protocol === 'stepfun.v1') stepfun(data, quota)
  if (protocol === 'tavily.v1') tavily(data, quota)
  if (protocol === 'commandcode.v1') commandcode(data, quota)
  check(quota.windows.length || quota.balances?.length || quota.available === false || quota.partial === true)
  return quota
}

export function openDesignQuota(scopeValue: unknown, body: string): Quota {
  const scope = usageObject(scopeValue)
  const data = usageObject(usageJSON(body))
  const plan = usageObject(data.codingPlan)
  check(typeof scope.workspaceId === 'string' && scope.workspaceId.trim()
    && typeof scope.workspaceMemberId === 'string' && scope.workspaceMemberId.trim()
    && data.schemaVersion === '1' && data.workspaceId === scope.workspaceId
    && data.workspaceMemberId === scope.workspaceMemberId && data.modelId === null
    && plan.workspaceId === scope.workspaceId && typeof plan.eligible === 'boolean'
    && (plan.tier === null || ['go', 'plus', 'pro', 'max', 'ultra'].includes(String(plan.tier)))
    && Array.isArray(plan.windows))
  const ids = new Set<string>()
  const windows = plan.windows.map(value => {
    const w = usageObject(value)
    const name = label(w.policyId)
    const total = integer(w.limitCredits)
    const amount = integer(w.remainingCredits)
    const seconds = Number(integer(w.durationSeconds))
    check(!ids.has(name) && Number.isSafeInteger(seconds) && seconds > 0 && BigInt(total) > 0n
      && ['activity_triggered', 'anchored_recurring'].includes(String(w.resetMode)))
    ids.add(name)
    // Concurrent requests may make consumption exceed the allowance. The server owns the remainder.
    // 并发可使已用量超过额度，剩余额度仍以上游为准。
    const result = meter({ name, slot: 'rolling', total, amount, seconds,
      used: integer(w.usedCredits), unit: 'credits', reset: timestamp(w.resetsAt), available: plan.eligible as boolean })
    // Truncate to basis points without rounding a partly used window up to 100%.
    // 按基点截断，避免不足满额时因四舍五入显示为 100%。
    result.remaining = Number(BigInt(amount) * 10000n / BigInt(total)) / 100
    timestamp(w.windowStart)
    return result
  }).sort((a, b) => a.seconds! - b.seconds!)
  return { observed: Date.now(), windows, available: plan.eligible as boolean,
    plan: plan.tier === null ? undefined : String(plan.tier).replace(/^./, c => c.toUpperCase()),
    balances: [{ currency: 'USD', amount: decimal(data.balanceUsd, true) }] }
}
