import type { MediaAmounts, MediaPrice, MediaRule, MediaUnit } from '../model-catalog/pricing.ts'

export type MediaDetail = {
  service: string
  action: string
  status: 'submitted' | 'completed' | 'failed' | 'interrupted'
  amounts: MediaAmounts
  resolution?: string
  mode?: string
  pixels?: number
  videoInput?: boolean
  reference?: boolean
  layers?: boolean
  totalTokens?: number
  billing?: 'plan' | 'api'
}

export function indexMedia(prices: MediaPrice[] = []) {
  const index = new Map<string,MediaPrice>()
  for (const m of prices) {
    for (const name of [m.id,m.id.slice(m.id.indexOf('/') + 1),...m.aliases ?? []]) index.set(name.toLowerCase(),m)
  }
  return index
}

export function unitScale(key: string) {
  return /(?:In|Out|Read)$/.test(key) || ['input','output','read','characters','bytes','processed','videoTokens'].includes(key) ? 1e6 : 1
}

function applicable(r: MediaRule, m: MediaDetail, time: number) {
  if (time < (r.from ?? 0) || time >= (r.until ?? Infinity) || (r.services && !r.services.includes(m.service))) return false
  const c = r.when
  if (!c) return true
  for (const key of ['action','resolution','mode','videoInput','reference','layers'] as const)
    if (c[key] !== undefined && c[key] !== m[key]) return false
  if (c.duration !== undefined && m.amounts.seconds !== c.duration) return false
  if ((c.minInput !== undefined || c.maxInput !== undefined) && m.amounts.input === undefined) return false
  const input = (m.amounts.input ?? 0) + (m.amounts.read ?? 0)
  return (c.minPixels === undefined || m.pixels !== undefined && m.pixels > c.minPixels) &&
    (c.maxPixels === undefined || m.pixels !== undefined && m.pixels <= c.maxPixels) &&
    (c.minInput === undefined || input > c.minInput) && (c.maxInput === undefined || input <= c.maxInput)
}

function quantity(key: MediaUnit, m: MediaDetail, rule: MediaRule) {
  const q = m.amounts
  if ((key === 'hours' || key === 'minutes') && q.audioSeconds != null)
    return (rule.roundSeconds ? Math.ceil(q.audioSeconds) : q.audioSeconds) / (key === 'hours' ? 3600 : 60)
  if (key === 'inputImages' && q.inputImages !== undefined) return Math.max(0,q.inputImages - (rule.freeImages ?? 0))
  return q[key]
}

const splits = {
  input:['textIn','audioIn','imageIn','videoIn'],
  read:['textRead','audioRead','imageRead','videoRead'],
  output:['textOut','audioOut','imageOut','videoOut'],
} as const

function uncovered(rates:MediaAmounts, amounts:MediaAmounts) {
  const uses = (key:keyof typeof splits) => rates[key] !== undefined || splits[key].some(k=>rates[k] !== undefined)
  for (const key of ['read','input','output'] as const) {
    if (rates[key] !== undefined || !(uses(key) || key === 'read' && uses('input'))) continue
    const keys = splits[key]
    if (keys.some(k=>amounts[k] && rates[k] === undefined) ||
        amounts[key] !== undefined && keys.reduce((n,k)=>n+(amounts[k] ?? 0),0) !== amounts[key]) return key
  }
}

// Unreported quantities are unknown. A missing meter must never turn a partial charge into a complete estimate.
// 未上报的计费量不能按零处理，防止只收集到部分用量时低估总价。
export function mediaEstimate(table: Map<string,MediaPrice>, model: string, m: MediaDetail, time: number) {
  const id = model.toLowerCase()
  const price = table.get(m.service + '/' + id) ?? table.get(id)
  if (!price || m.billing === 'plan') return {}
  if (price.pending?.some(a=>a===m.action)) return { price, missing:'pending' as const }
  const matches = price.rules.filter(r=>applicable(r,m,time))
  const scoped = matches.filter(r=>r.services)
  const candidates = scoped.length ? scoped : matches
  if (candidates.length !== 1) return { price }
  const rule = candidates[0]!
  const lines = (Object.keys(rule.rates) as MediaUnit[]).map(unit=>{
    const count = quantity(unit,m,rule)
    const rate = rule.rates[unit]!
    const cost = count === undefined || !Number.isFinite(count) || count < 0 ? undefined : count * rate / unitScale(unit)
    return { unit,count,rate,cost }
  })
  const missing = uncovered(rule.rates,m.amounts)
  const complete = !missing && m.status === 'completed' && lines.every(line=>line.cost !== undefined)
  // Sum like units before conversion so sub-cent prices are rounded only once.
  // 同单位先汇总再换算，避免逐项换算引入额外舍入误差。
  const scale = unitScale(lines[0]!.unit)
  const total = complete ? Math.max(rule.minimum ?? 0,lines.every(l=>unitScale(l.unit)===scale)
    ? lines.reduce((n,l)=>n+l.count!*l.rate,0)/scale : lines.reduce((n,l)=>n+l.cost!,0)) : undefined
  // Reject overflow at the same precision for both receipts and ledger rows.
  // 工具回执与账本统一按十亿分之一货币单位检查溢出。
  const safe = total !== undefined && Number.isSafeInteger(Math.round(total * 1e9))
  if (total !== undefined && !safe) return {price,rule,lines,missing:'overflow' as const}
  return { price,rule,lines,missing,cost:total }
}
