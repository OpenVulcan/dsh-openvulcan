import type { UsageSpec } from '../model-catalog/runtime.ts'
import { object } from '../provider-chatgpt/protocol.ts'
import type { Quota } from './contracts.ts'
import { parseExtendedQuota } from './extended-quota.ts'

type Window = Quota['windows'][number]

function check(valid: unknown): asserts valid {
  if (!valid) throw new Error('Invalid account usage response.')
}

function row(value: unknown) {
  check(object(value))
  return value
}

function label(value: unknown) {
  check(typeof value === 'string' && value.trim() && value.length <= 128 && !/[\x00-\x1f]/.test(value))
  return value.trim()
}

function decimal(value: unknown, signed = false) {
  check(typeof value === 'string' && value.length <= 64 && /^-?\d+(\.\d+)?$/.test(value)
    && (signed || !value.startsWith('-')))
  return value
}

function integer(value: unknown) {
  const n = decimal(value)
  check(!n.includes('.'))
  return n
}

function format(n: bigint, scale: number) {
  const digits = String(n).padStart(scale + 1, '0')
  return scale ? (digits.slice(0, -scale) + '.' + digits.slice(-scale)).replace(/\.?0+$/, '') : digits
}

function subtract(total: string, used: string) {
  const places = (n: string) => n.split('.')[1]?.length ?? 0
  const scale = Math.max(places(total), places(used))
  const units = (n: string) => BigInt(n.replace('.', '') + '0'.repeat(scale - places(n)))
  const left = units(total) - units(used)
  check(left >= 0n)
  return format(left, scale)
}

function meter(w: Window): Window {
  if (w.amount !== undefined && w.total !== undefined) {
    check(Number(w.amount) <= Number(w.total))
    if (w.remaining === undefined && Number(w.total) > 0) {
      w.remaining = Math.round(10000 * Number(w.amount) / Number(w.total)) / 100
    }
  }
  return w
}

function reset(value: unknown) {
  if (value == null || value === '' || value === '0') return
  const s = label(value)
  const n = /^\d{13}$/.test(s) ? Number(s) : Date.parse(s)
  if (Number.isFinite(n) && n > 0 && !/^\d{1,12}$/.test(s)) return n
}

// The MiniMax usage_count field is the remaining count, not consumption.
// MiniMax 的 usage_count 表示可用次数，不能再次用总额相减。
function minimax(data: Record<string, unknown>) {
  check(row(data.base_resp).status_code === '0' && Array.isArray(data.model_remains))
  return data.model_remains.flatMap(item => {
    const m = row(item)
    const name = label(m.model_name)
    const unavailable = m.current_interval_total_count === '0' && m.current_weekly_total_count === '0'
      && m.current_interval_status === '3' && m.current_weekly_status === '3'
    return (['rolling', 'weekly'] as const).map(slot => {
      const weekly = slot === 'weekly'
      const prefix = weekly ? 'current_weekly_' : 'current_interval_'
      const w: Window = { name, slot, reset: reset(weekly ? m.weekly_end_time : m.end_time) }
      if (unavailable) return { ...w, available: false }
      if (weekly && m.current_weekly_status === '3') return { ...w, unlimited: true }
      const percent = m[prefix + 'remaining_percent']
      const remaining = percent == null ? undefined : Number(decimal(percent))
      check(remaining === undefined || remaining <= 100)
      const total = integer(m[prefix + 'total_count'])
      const amount = integer(m[prefix + 'usage_count'])
      return meter({ ...w, unit: 'requests', amount, total, used: subtract(total, amount), remaining })
    })
  })
}

function kimi(data: Record<string, unknown>, quota: Quota) {
  const level = row(row(data.user ?? {}).membership ?? {}).level
  const levels = new Map([['LEVEL_TRIAL', 'Andante'], ['LEVEL_BASIC', 'Moderato'],
    ['LEVEL_INTERMEDIATE', 'Allegretto'], ['LEVEL_ADVANCED', 'Allegro']])
  if (level) quota.plan = levels.get(label(level)) ?? label(level)
  function add(value: unknown, slot: Window['slot']) {
    const source = row(value)
    const d = row(source.detail ?? source)
    const title = [source.name, source.title, source.scope, d.name, d.title].find(s => typeof s === 'string' && s.trim())
    const range = row(source.window ?? source)
    const duration = range.duration ?? d.duration
    const unit = range.timeUnit ?? range.time_unit ?? d.timeUnit ?? d.time_unit
    const scale = new Map([['minute', 60], ['hour', 3600], ['day', 86400], ['week', 604800]])
    const factor = typeof unit === 'string' ? scale.get(unit.toLowerCase().replace(/s$/, '')) : undefined
    const seconds = duration && factor ? Number(decimal(duration)) * factor : undefined
    const total = d.limit == null ? undefined : decimal(d.limit)
    const used = d.used == null ? undefined : decimal(d.used)
    const amount = d.remaining != null ? decimal(d.remaining) : total && used ? subtract(total, used) : undefined
    if (total || amount || used) quota.windows.push(meter({
      name: title ? label(title) : 'Kimi', slot, total, used, amount, seconds,
      reset: reset(d.resetAt || d.reset_at || d.resetTime || d.reset_time),
    }))
  }
  if (data.usage) add(data.usage, 'weekly')
  if (data.limits !== undefined) {
    check(Array.isArray(data.limits))
    for (const item of data.limits) add(item, 'rolling')
  }
}

function go(data: Record<string, unknown>, quota: Quota) {
  check(data.product === 'go' || data.product === 'go-plus')
  quota.plan = data.product === 'go' ? 'OpenCode Go' : 'OpenCode Go Plus'
  if (data.access === null) { quota.available = false; return }
  const meters = row(row(data.access).meters)
  for (const [key, slot] of [['fiveHour', 'primary'], ['week', 'weekly'], ['month', 'monthly']] as const) {
    const m = row(meters[key])
    const limit = BigInt(integer(m.limitMicroCents))
    const used = BigInt(integer(m.usedMicroCents))
    quota.windows.push(meter({
      name: 'Go', slot, seconds: key === 'fiveHour' ? 18000 : undefined,
      total: format(limit, 8), amount: format(limit > used ? limit - used : 0n, 8),
      used: format(used, 8), unit: 'USD', reset: reset(m.resetsAt),
    }))
  }
}

// Node 24 exposes the original numeric lexeme. Keep exact credit counts and decimal
// balances even when a JSON number exceeds the precision of a JavaScript number.
// 直接使用 JSON 数字的原始文本，避免大整数积分和小数余额发生精度损失。
export function parseQuota(protocol: Exclude<UsageSpec['protocol'], 'codex.v1'>, body: string): Quota {
  const extended = parseExtendedQuota(protocol, body)
  if (extended) return extended
  const value: unknown = JSON.parse(body, (_k: string, v: unknown, context?: { source?: string }) =>
    typeof v === 'number' ? context?.source : v)
  const quota: Quota = { observed: Date.now(), windows: [] }
  if (protocol === 'go.v1' && value === null) return { ...quota, available: false }
  const data = row(value)
  switch (protocol) {
    case 'minimax.v1': quota.windows = minimax(data); break
    case 'kimi.v1': kimi(data, quota); break
    case 'go.v1': go(data, quota); break
    case 'deepseek.v1':
    case 'mimo-balance.v1': {
      const mimo = protocol === 'mimo-balance.v1'
      check(!mimo || data.object === 'balance')
      check(Array.isArray(data.balance_infos) && data.balance_infos.length && typeof data.is_available === 'boolean')
      quota.available = data.is_available
      quota.balances = data.balance_infos.map(item => {
        const b = row(item)
        check(b.currency === 'CNY' || b.currency === 'USD')
        return { amount: decimal(mimo ? b.total_available : b.total_balance, true), currency: b.currency }
      })
      break
    }
    case 'openrouter.v1': {
      const b = row(data.data)
      quota.balances = [{ amount: subtract(decimal(b.total_credits), decimal(b.total_usage)), currency: 'USD' }]
      break
    }
    case 'mimo-plan.v1': {
      check(data.object === 'token_plan')
      const q = row(data.quota)
      const end = label(row(data.period).end_at)
      quota.plan = label(data.plan_code)
      quota.windows.push(meter({ name: 'MiMo', slot: 'billing', total: integer(q.total_credits),
        amount: integer(q.remaining_credits), used: integer(q.used_credits), unit: 'credits',
        reset: reset(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(end) ? end.replace(' ', 'T') + 'Z' : end) }))
    }
  }
  check(quota.windows.length || quota.balances?.length || quota.available === false)
  return quota
}
