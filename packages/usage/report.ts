import { indexMedia, mediaEstimate } from './media-price.ts'
import { accountPrefix, originalAccountId, type AccountDirectory } from '../accounts/contracts.ts'
import { brand } from '../model-manager/brands.ts'
import { defaultExchange, offerFor, estimate, indexPrices, matchPrice, priceKey, type Pricing, type Report, type Sample } from './prices.ts'
import type { History } from './history.ts'

export type Blocks = Map<string, Sample[]>
export function mergeHistory(previous: Blocks | undefined, history: History): Blocks {
  const blocks = history.removed ? new Map(previous) : new Map<string, Sample[]>()
  for (const token of history.removed ?? []) blocks.delete(token)
  let offset = 0
  for (const [token, size] of history.parts) {
    blocks.set(token, history.parts.length === 1 ? history.records : history.records.slice(offset, offset + size))
    offset += size
  }
  if (offset !== history.records.length) throw new Error('Incomplete usage snapshot.')
  return blocks
}

export function directoryKey(directory?: AccountDirectory) {
  return directory && JSON.stringify([
    directory.sources.map(s => [s.id, s.name, s.originalLabel]),
    directory.accounts.map(a => [a.id, a.provider, a.label]),
  ])
}

export function createRater(report: Pricing, directory: AccountDirectory | undefined, exchange = defaultExchange) {
  const media = indexMedia(report.media)
  const table = indexPrices(report.prices)
  const sources = new Map(directory?.sources.map(s => [s.id, s]))
  const accounts = new Map(directory?.accounts.map(a => [a.id, a]))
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
    const rule = report.invalidMatches ? undefined : matchPrice(service, model, table, choice)
    return { key, model, service, entry, family, account: route, name, missing, rule, choice }
  }
  function rateBlock(records: Sample[]) {
    const routes = new Map<string, ReturnType<typeof resolve>>()
    const textRoutes = new Set<string>()
    const providers = new Map<string, Map<string, ReturnType<typeof resolve>>>()
    const rows = records.map(record => {
      let models = providers.get(record.provider)
      if (!models) providers.set(record.provider, models = new Map())
      let identity = models.get(record.model)
      if (!identity) {
        identity = resolve(originalAccountId(record.provider, directory), record.model)
        models.set(record.model, identity)
      }
      routes.set(identity.key,identity)
      if (!record.media) textRoutes.add(identity.key)
      const charge = record.media && mediaEstimate(media,record.model,record.media,record.time)
      const price = record.media ? undefined : identity.rule
      const offer = price && 'offers' in price ? offerFor(price,identity.service,record) : undefined
      const computed = estimate(record, price && 'tiers' in price ? price : offer)
      // Normalize before aggregating. A CNY-only rate must never enter a USD total unchanged.
      // 汇总前统一币种。人民币原价不能当成美元相加。
      const divisor = (charge?.rule ?? offer)?.currency === 'CNY' ? exchange : 1
      const amount = record.media ? charge?.cost : computed.cost
      const cost = amount == null || !Number.isFinite(divisor) || divisor <= 0 ? undefined : amount / divisor
      return { ...record, ...identity, ...computed, rule:price, charge, offer, divisor, cost }
    })
    return { rows, routes, textRoutes }
  }
  const cache = new WeakMap<Sample[], ReturnType<typeof rateBlock>>()
  return (blocks: Iterable<Sample[]>) => {
    const batches: ReturnType<typeof rateBlock>['rows'][] = []
    const routes = new Map<string, ReturnType<typeof resolve>>()
    const textRoutes = new Set<string>()
    for (const block of blocks) {
      let result = cache.get(block)
      if (!result) {
        result = rateBlock(block)
        cache.set(block, result)
      }
      for (const [key, route] of result.routes) routes.set(key, route)
      for (const key of result.textRoutes) textRoutes.add(key)
      batches.push(result.rows)
    }
    const rows = batches.flat()
    rows.sort((a, b) => b.time - a.time)
    return { rows, routes: [...routes.values()].filter(r=>textRoutes.has(r.key)), allRoutes:[...routes.values()] }
  }
}

export function rate(report: Report, directory: AccountDirectory | undefined) {
  return createRater(report, directory)([report.records])
}

export type Result = ReturnType<typeof rate>
export type Row = Result['rows'][number]
export type Route = Result['routes'][number]
export type GroupBy = 'botRuns' | 'models' | 'providers' | 'accounts'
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
    const key = mode === 'botRuns' ? (r.botKind ?? 'botService') + '/' + (r.botRef ?? '')
      : mode === 'providers' ? r.family.id || r.service : mode === 'accounts' ? r.account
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
