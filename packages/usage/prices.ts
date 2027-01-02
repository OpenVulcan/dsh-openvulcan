import type { MediaPrice, Listing, Offer, Tier, Rates, Band } from '../model-catalog/pricing.ts'
export type { Tier, Rates, Band }
export const usagePath = '/api/openvulcan/statistics'
export const defaultExchange = 7
export const minuteMs = 60_000
export type ServiceTier = Offer['mode'] | 'priority' | 'unknown'
export type Rule = { tiers: Tier[]; offset?: number; bands?: Band[] }
export type Price = Listing
export type Snapshot = { version?: string; updated: number; prices: Price[]; media?: MediaPrice[] }
export type Choice = { ref: string } | { custom: Rule }
export type Choices = Record<string, Choice>
export type BotKind = 'botMain' | 'botAgent' | 'botGroup' | 'botAutomation' | 'botTask' | 'botService'
export interface Sample {
  botKind?: BotKind
  botRef?: string
  estimatedContext?: number
  estimatedTools?: number
  source?: 'detection' | 'media' | 'collaboration' | 'memory'
  media?: import('./media-price.ts').MediaDetail
  time: number; provider: string; model: string; input: number; output: number; read: number; write: number; total: number
  serviceTier?: ServiceTier; effort?: string; latency?: number; speed?: number; attempt: boolean
}
export type Pricing = Snapshot & { stale: boolean; choices: Choices; revision: string; invalidMatches?: boolean }
export type Report = Pricing & { records: Sample[]; failed: number }

const validNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e9
function validTiers(tiers: Tier[]) {
  return Array.isArray(tiers) && tiers.length > 0 && tiers.length <= 32 && tiers.every((t, i) =>
    validNumber(t?.above) && Number.isInteger(t.above) && (i ? t.above > tiers[i-1]!.above : t.above === 0) &&
    Array.isArray(t.rates) && t.rates.length === 4 && t.rates.every((v, k) => validNumber(v) || (k >= 2 && v === null)))
}
export function validRule(rule: Rule) {
  if (!validTiers(rule?.tiers) || 'offers' in rule) return false
  if (rule.bands === undefined) return true
  if (!Array.isArray(rule.bands) || rule.bands.length > 40 || !Number.isInteger(rule.offset) ||
    Math.abs(rule.offset!) > 840) return false
  return rule.bands.every((b, i, all) => validTiers(b?.tiers) && Array.isArray(b.days) &&
    b.days.length > 0 && b.days.length <= 7 && b.days.every(d => Number.isInteger(d) && d >= 0 && d < 7) &&
    Number.isInteger(b.start) && Number.isInteger(b.end) && b.start >= 0 && b.end <= 1440 && b.start < b.end &&
    !all.slice(0, i).some(other => b.start < other.end && b.end > other.start && other.days.some(d => b.days.includes(d))))
}
export function validChoice(choice: Choice) {
  return !!choice && typeof choice === 'object' && Object.keys(choice).length === 1 &&
    ('ref' in choice ? typeof choice.ref === 'string' && /^(official|zen|deepseek):[\w./:-]+$/.test(choice.ref)
      : 'custom' in choice && validRule(choice.custom))
}

export const priceKey = (provider: string, model: string) => JSON.stringify([provider, model])
export const priceId = (price: Price) => 'official:' + price.id

// Keep numeric boundaries and every edition token, including free, fast and pro.
// 保留版本数字的分段及所有档位词，避免把免费版、加速版和专业版并入基础版。
function variant(value: string) {
  return value.trim().toLowerCase().replace(/:free$/, '-free').replace(/[\s._-]+/g, '-')
    .replace(/([a-z])(\d)/g, '$1-$2').replace(/-ultrafast$/, '-ultra-fast')
}

function withoutDate(id: string) {
  // Only Claude release dates are interchangeable. Other revisions must be explicit aliases.
  // 仅 Claude 的发行日期可以省略，其他版本须在目录中明确声明。
  const stamp = /^claude-.+?-(20\d{2}-?\d{2}-?\d{2})$/.exec(id)
  if (!stamp) return
  const digits = stamp[1]!.replaceAll('-', '')
  const year = Number(digits.slice(0, 4))
  const month = Number(digits.slice(-4, -2)), day = Number(digits.slice(-2))
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCMonth() === month - 1 && date.getUTCDate() === day) return id.slice(0, -stamp[1]!.length - 1)
}

type Lookup = Map<string, Price | null>
function register(index: Lookup, key: string, price: Price) {
  // A collision blocks automatic pricing regardless of upstream row order.
  // 同一来源下有多个候选时留给用户指定，不依赖上游排序。
  const prior = index.get(key)
  index.set(key, prior === undefined || prior === price ? price : null)
}

export function indexPrices(prices: Iterable<Price>) {
  const refs = new Map<string, Price>()
  const scoped: Lookup = new Map()
  const ids: Lookup = new Map(), aliases: Lookup = new Map()
  for (const price of prices) {
    refs.set(priceId(price), price)
    for (const ref of price.legacy ?? []) refs.set(ref, price)
    for (const [service,names] of Object.entries(price.serviceAliases ?? {})) {
      for (const name of names) register(scoped, service + ':' + variant(name), price)
    }
    register(ids, price.id.toLowerCase(), price)
    for (const alias of [price.id,price.name,...(price.aliases ?? [])]) register(aliases, variant(alias), price)
  }
  return { refs, ids, aliases, scoped }
}

export function supportsService(price: Price, source: string) {
  return price.offers.some(o=>!o.services || o.services.includes(source))
}

export function matchPrice(source: string, model: string,
  table: ReturnType<typeof indexPrices> | ReadonlyMap<string, Price>, choice?: Choice) {
  const found = lookupPrice(source,model,table,choice)
  return found && 'offers' in found && !supportsService(found,source) ? undefined : found
}

function lookupPrice(source: string, model: string,
  table: ReturnType<typeof indexPrices> | ReadonlyMap<string, Price>, choice?: Choice) {
  const { refs, ids, aliases, scoped } = 'refs' in table ? table : indexPrices(table.values())
  if (choice) return 'ref' in choice ? refs.get(choice.ref) : choice.custom
  const id = model.trim().toLowerCase()
  if (!id) return
  if (ids.has(id)) return ids.get(id) ?? undefined
  const specific = scoped.get(source + ':' + variant(id))
  if (specific !== undefined) return specific ?? undefined
  // Qualified publisher aliases can denote a different release from the current native ID.
  // 路由端的完整名称可能指向旧版，应先匹配再移除命名空间。
  if (id.includes('/') && aliases.has(variant(id))) return aliases.get(variant(id)) ?? undefined
  const leaf = id.replace(/^(?:[\w.-]+\/)+/, '')
  const key = variant(leaf)
  const candidates = [key]
  if (leaf !== id) candidates.push(variant(id.replaceAll('/', '-')))
  const base = withoutDate(key)
  if (base) candidates.push(base)
  if (leaf !== id && ids.has(leaf)) return ids.get(leaf) ?? undefined
  for (const candidate of candidates) {
    const price = aliases.get(candidate)
    if (price !== undefined) return price ?? undefined
  }
}

export function activeOffer(offer: Offer, time: number) {
  return (offer.from === undefined || offer.from <= time) && (offer.until === undefined || time < offer.until)
}

// Select on every request: a route can change tier, price period or input band within a block.
// 同一账号和模型在一批记录中也会切换服务档位、价格生效期和输入量分段。
export function offerFor(price: Price, service: string, sample: Sample) {
  const mode = sample.serviceTier === 'priority' ? 'fast' : sample.serviceTier ?? 'standard'
  const offers = price.offers.filter(p => p.mode === mode && activeOffer(p, sample.time))
  const offer = offers.find(p => p.services?.includes(service)) ?? offers.find(p => !p.services)
  if (offer?.maxPrompt !== undefined && sample.input + sample.read + sample.write > offer.maxPrompt) return
  return offer
}

export function tiersAt(rule: Rule, time: number) {
  if (rule.bands) {
    const local = new Date(time + rule.offset! * minuteMs)
    const day = local.getUTCDay()
    const minute = local.getUTCHours() * 60 + local.getUTCMinutes()
    const band = rule.bands.find(b => b.days.includes(day) && b.start <= minute && minute < b.end)
    if (band) return band.tiers
  }
  return rule.tiers
}

// DSH records one write total. Use the five-minute estimate without changing the signed tier.
// DSH 只记录缓存写入总量。按五分钟估算，保留签名目录中的原始档位。
export const defaultWriteTTL = '5m'

export function withDefaultWrite(tier: Tier): Tier {
  const write = tier.writeByTTL?.[defaultWriteTTL]
  if (tier.rates[3] !== null || write === undefined) return tier
  const [input, output, read] = tier.rates
  return { ...tier, rates: [input, output, read, write] }
}

export function estimate(sample: Sample, rule: Rule | undefined) {
  if (!rule) return {}
  const tiers = tiersAt(rule, sample.time)
  // DSH reports uncached input separately. The tier applies to the entire request.
  // 缓存参与上下文门槛，四个用量桶分别计费，不再从新增输入里扣缓存。
  const input = sample.input + sample.read + sample.write
  const tier = withDefaultWrite(tiers.findLast(t => input > t.above) ?? tiers[0]!)
  const [uncached, standard, read, write] = tier.rates
  if (tier.thinkingOutput !== undefined && (!sample.effort || ['default','auto','unknown'].includes(sample.effort))) return { tier }
  const output = tier.thinkingOutput !== undefined && !['none','off'].includes(sample.effort!) ? tier.thinkingOutput : standard
  const cost = (read === null && sample.read || write === null && sample.write) ? undefined :
    (sample.input * uncached + sample.output * output + sample.read * (read ?? 0) + sample.write * (write ?? 0)) / 1e6
  return { cost, tier:output === standard ? tier : { ...tier,rates:[uncached,output,read,write] as Rates }, band: rule.bands ? tiers !== rule.tiers : undefined }
}

// Share account, tier and time-band pricing between the model picker and settled receipts.
// 选模参考价和已执行回执共用账号映射、服务档位及分时规则。
export function quoteModel(service: (id: string) => string, pricing?: Pricing) {
  const table = pricing && !pricing.invalidMatches ? indexPrices(pricing.prices) : undefined
  return (sample: Sample) => {
    if (!pricing || !table) return
    const provider = service(sample.provider)
    const rule = matchPrice(provider, sample.model, table, pricing.choices[priceKey(sample.provider, sample.model)])
    const offer = rule && 'offers' in rule ? offerFor(rule, provider, sample) : undefined
    const { cost } = estimate(sample, rule && 'tiers' in rule ? rule : offer)
    if (cost !== undefined) return cost / (offer?.currency === 'CNY' ? defaultExchange : 1)
  }
}
