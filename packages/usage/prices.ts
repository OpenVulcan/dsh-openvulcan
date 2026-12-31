export const usagePath = '/api/openvulcan/statistics'
export const priceSources = {
  zen: 'https://opencode.ai/docs/console/models/',
  deepseek: 'https://api-docs.deepseek.com/quick_start/pricing/',
}
export type Rates = [number, number, number | null, number | null]
export type Tier = { above: number; rates: Rates }
export type Band = { days: number[]; start: number; end: number; tiers: Tier[] }
export type Rule = { tiers: Tier[]; offset?: number; bands?: Band[]; cnHolidays?: boolean }
export type Price = Rule & { id: string; name: string; source: keyof typeof priceSources }
export type Snapshot = { updated: number; prices: Price[] }
export type Choice = { ref: string } | { custom: Rule }
export type Choices = Record<string, Choice>
export interface Sample {
  source?: 'detection'
  time: number; provider: string; model: string; input: number; output: number; read: number; write: number; total: number
  effort?: string; latency?: number; speed?: number; attempt: boolean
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
  if (!validTiers(rule?.tiers)) return false
  if (rule.bands === undefined) return rule.cnHolidays === undefined
  if (!Array.isArray(rule.bands) || rule.bands.length > 40 || !Number.isInteger(rule.offset) ||
    Math.abs(rule.offset!) > 840 || (rule.cnHolidays !== undefined && typeof rule.cnHolidays !== 'boolean')) return false
  return rule.bands.every((b, i, all) => validTiers(b?.tiers) && Array.isArray(b.days) &&
    b.days.length > 0 && b.days.length <= 7 && b.days.every(d => Number.isInteger(d) && d >= 0 && d < 7) &&
    Number.isInteger(b.start) && Number.isInteger(b.end) && b.start >= 0 && b.end <= 1440 && b.start < b.end &&
    !all.slice(0, i).some(other => b.start < other.end && b.end > other.start && other.days.some(d => b.days.includes(d))))
}
export function validChoice(choice: Choice) {
  return !!choice && typeof choice === 'object' && Object.keys(choice).length === 1 &&
    ('ref' in choice ? typeof choice.ref === 'string' && /^(zen|deepseek):[\w./:-]+$/.test(choice.ref)
      : 'custom' in choice && validRule(choice.custom))
}

// State Council holiday schedules. DeepSeek treats every weekend as off-peak, even make-up workdays.
// 按国务院放假通知列出假期，DeepSeek 的周末调休上班日仍按低谷处理。
const holidays: Record<number, number[][]> = {
  2026: [[101,103],[215,223],[404,406],[501,505],[619,621],[925,927],[1001,1007]],
  2027: [[101,103],[205,213],[403,405],[501,505],[609,609],[915,915],[1001,1007]],
}
export const priceKey = (provider: string, model: string) => JSON.stringify([provider, model])
export const priceId = (price: Price) => price.source + ':' + price.id
export function matchPrice(source: string, model: string, table: Map<string, Price>, choice?: Choice) {
  if (choice) return 'ref' in choice ? table.get(choice.ref) : choice.custom
  const id = model.trim().toLowerCase()
  if (['deepseek', 'deepseek-official', 'deepseek-account'].includes(source)) {
    const direct = table.get('deepseek:' + id) ?? [...table.values()].find(p => p.source === 'deepseek' && p.name.toLowerCase() === id)
    if (direct) return direct
  }
  // When Zen has no such ID, allow an exact official match as a reference for third-party plans.
  // 其他套餐优先按 Zen 同名条目估算，缺失时才使用完全同名的官方参考价。
  return table.get('zen:' + id) ?? table.get('deepseek:' + id)
}
export function estimate(sample: Sample, rule: Rule | undefined) {
  if (!rule) return {}
  let tiers = rule.tiers
  if (rule.bands) {
    const local = new Date(sample.time + rule.offset! * 60000)
    const date = (local.getUTCMonth() + 1) * 100 + local.getUTCDate()
    const calendar = holidays[local.getUTCFullYear()]
    const day = local.getUTCDay()
    const minute = local.getUTCHours() * 60 + local.getUTCMinutes()
    const band = rule.bands.find(b => b.days.includes(day) && b.start <= minute && minute < b.end)
    if (band && rule.cnHolidays && !calendar) return {}
    if (band && !(rule.cnHolidays && calendar?.some(([a,b]) => date >= a! && date <= b!))) tiers = band.tiers
  }
  // DSH reports uncached input separately. The tier applies to the entire request.
  // 缓存参与上下文门槛，四个用量桶分别计费，不再从新增输入里扣缓存。
  const input = sample.input + sample.read + sample.write
  const tier = tiers.findLast(t => input > t.above) ?? tiers[0]!
  const [uncached, output, read, write] = tier.rates
  const cost = (read === null && sample.read || write === null && sample.write) ? undefined :
    (sample.input * uncached + sample.output * output + sample.read * (read ?? 0) + sample.write * (write ?? 0)) / 1e6
  return { cost, tier, band: rule.bands ? tiers !== rule.tiers : undefined }
}
