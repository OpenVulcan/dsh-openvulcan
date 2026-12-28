import { accountPrefix, originalAccountId, type AccountDirectory } from '../accounts/contracts.ts'
import { brand } from '../model-manager/brands.ts'
import { estimate, matchPrice, priceId, priceKey, type Report, type Sample } from './prices.ts'

export function rate(report: Report, directory: AccountDirectory | undefined) {
  const table = new Map(report.prices.map(p => [priceId(p), p]))
  const sources = new Map(directory?.sources.map(s => [s.id, s]))
  const accounts = new Map(directory?.accounts.map(a => [a.id, a]))
  const routes = new Map<string, ReturnType<typeof resolve>>()
  function resolve(route: string, model: string) {
    const profile = accounts.get(route)
    const service = originalAccountId(profile?.provider ?? route, directory)
    const source = sources.get(service)
    const missing = !profile && service.startsWith(accountPrefix)
    const family = missing ? { id: '', name: '' } : brand(service, source?.name ?? service)
    const name = profile?.label || source?.originalLabel
    const entry = source?.name ?? (missing ? '' : service)
    const key = priceKey(route, model)
    const choice = report.choices[key]
    const rule = matchPrice(service, model, table, choice)
    return { key, model, service, entry, family, account: route, name, missing, rule, choice }
  }
  const rows = report.records.map(record => {
    const route = originalAccountId(record.provider, directory)
    const key = priceKey(route, record.model)
    let identity = routes.get(key)
    if (!identity) {
      identity = resolve(route, record.model)
      routes.set(key, identity)
    }
    return { ...record, ...identity, ...estimate(record, identity.rule) }
  }).sort((a, b) => b.time - a.time)
  return { rows, routes: [...routes.values()] }
}

export type Result = ReturnType<typeof rate>
export type Row = Result['rows'][number]
export type Route = Result['routes'][number]
export type GroupBy = 'models' | 'providers' | 'accounts'
export const empty = () => ({ requests: 0, total: 0, input: 0, output: 0, read: 0, write: 0, cost: 0, unknown: 0 })
export type Totals = ReturnType<typeof empty>
export function add(sum: Totals, row: Sample & { cost?: number }) {
  sum.requests++
  for (const key of ['input', 'output', 'read', 'write', 'total'] as const) sum[key] += row[key]
  if (row.cost == null) sum.unknown++
  else sum.cost += row.cost
  return sum
}

export function groups(rows: Row[], mode: GroupBy, merge: boolean) {
  const buckets = new Map<string, { sample: Row; sum: Totals; key: string }>()
  for (const r of rows) {
    const key = mode === 'providers' ? r.family.id || r.service : mode === 'accounts' ? r.account
      : priceKey(merge ? r.service : r.account, r.model)
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = { sample: r, sum: empty(), key }
      buckets.set(key, bucket)
    }
    add(bucket.sum, r)
  }
  return [...buckets.values()].sort((a,b) => b.sum.total - a.sum.total)
}

export function dayKey(date: Date) {
  return [date.getFullYear(), String(date.getMonth()+1).padStart(2,'0'), String(date.getDate()).padStart(2,'0')].join('-')
}
export function offsetDay(base: Date, n: number) {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + n)
}

export function trend(rows: Row[], from: Date, to: Date) {
  const hourly = dayKey(from) === dayKey(to)
  const monthly = to.getTime() - from.getTime() > 92 * 86400000
  const key = (date: Date) => hourly ? String(date.getHours()).padStart(2,'0') + ':00' : dayKey(date).slice(0, monthly ? 7 : 10)
  const points = new Map<string, Totals>()
  if (hourly) for (let h = 0; h < 24; h++) points.set(String(h).padStart(2,'0') + ':00', empty())
  else for (let d = from; d <= to; d = monthly ? new Date(d.getFullYear(), d.getMonth()+1, 1) : offsetDay(d, 1)) points.set(key(d), empty())
  for (const row of rows) {
    const point = points.get(key(new Date(row.time)))
    if (point) add(point, row)
  }
  return [...points]
}
