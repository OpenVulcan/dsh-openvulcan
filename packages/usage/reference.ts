import { priceId, validRule, type Price, type Rates, type Snapshot } from './prices.ts'

function requirePrice(ok: unknown): asserts ok {
  if (!ok) throw new Error('Unexpected reference pricing format.')
}
function tables(html: string) {
  return Array.from(html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi), t =>
    Array.from(t[1]!.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), r =>
      Array.from(r[1]!.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi), c =>
        c[1]!.replace(/<(del|sup)>[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ')
          .replaceAll('&gt;', '>').replaceAll('&le;', '≤').replaceAll('&amp;', '&').replace(/\s+/g, ' ').trim())))
}
function dollar(cell: string) {
  if (cell === 'Free') return 0
  if (cell === '-') return null
  requirePrice(/^\$\d+(\.\d+)?$/.test(cell))
  return Number(cell.slice(1))
}

export function parseZen(page: string) {
  const all = tables(page)
  const ids = all.find(t => t[0]?.[1] === 'Model ID')
  const pricing = all.find(t => t[0]?.join('|') === 'Model|Input|Output|Cached Read|Cached Write')
  requirePrice(ids && pricing)
  const models = new Map(ids.slice(1).map(row => [row[0], row[1]]))
  const entries = new Map<string, Price>()
  const boundaries = new Map<string, number>()
  for (const [title, ...cells] of pricing.slice(1)) {
    requirePrice(title && cells.length === 4)
    const label = title.replace(/ \(\d+% off\)$/, '')
    const tier = / \(([≤>]) ([\d.]+)([KM]?) tokens\)$/.exec(label)
    const name = tier ? label.slice(0, tier.index) : label
    const id = models.get(name)
    requirePrice(id && /^[\w./:-]+$/.test(id))
    const price: Price = entries.get(id) ?? { id, name, source: 'zen', tiers: [] }
    const limit = tier ? Number(tier[2]) * (tier[3] === 'K' ? 1000 : tier[3] === 'M' ? 1e6 : 1) : 0
    if (tier?.[1] === '≤') boundaries.set(id, limit)
    if (tier?.[1] === '>') {
      requirePrice(boundaries.get(id) === limit)
      boundaries.delete(id)
    }
    price.tiers.push({ above: tier?.[1] === '>' ? limit : 0, rates: cells.map(dollar) as Rates })
    entries.set(id, price)
  }
  requirePrice(!boundaries.size)
  return [...entries.values()]
}

export function parseDeepSeek(page: string): Price[] {
  const table = tables(page).find(t => t[0]?.[0] === 'MODEL')
  const text = page.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ')
  const schedule = /Peak hours are ([\d: ,and-]+) UTC, Monday through Friday, excluding Chinese public holidays\./.exec(text)
  requirePrice(table && schedule)
  const clock = (s: string) => Number(s.slice(0,2)) * 60 + Number(s.slice(3))
  const windows = schedule[1]!.split(/, (?:and )?| and /).map(pair => {
    const span = /^(\d\d:[0-5]\d) - (\d\d:[0-5]\d)$/.exec(pair)
    requirePrice(span)
    // China-local calendar days select both the weekday and the holiday.
    // 按北京时间判断星期和法定节假日。
    return { days: [1,2,3,4,5], start: clock(span[1]!) + 480, end: clock(span[2]!) + 480 }
  })
  const rows = table.filter(row => row.includes('PEAK') || row.includes('OFF-PEAK'))
  requirePrice(rows.length === 6 && rows[0]?.some(s => s.includes('CACHE HIT')) &&
    rows[2]?.some(s => s.includes('CACHE MISS')) && rows[4]?.includes('1M OUTPUT TOKENS'))
  const ids = table[0]!.slice(1)
  const versions = table.find(row => row[0] === 'MODEL VERSION')?.slice(1)
  return ids.map((id, i) => {
    const tier = (index: number) => {
      const rates = [2,4,0].map(k => {
        const row = rows[k+index]!
        requirePrice(row.at(-ids.length-1) === (index ? 'PEAK' : 'OFF-PEAK'))
        return dollar(row.at(i-ids.length)!)
      })
      return [{ above: 0, rates: [...rates, null] as Rates }]
    }
    return { id, name: versions?.[i] ?? id, source: 'deepseek', tiers: tier(0), offset: 480, cnHolidays: true,
      bands: windows.map(b => ({ ...b, tiers: tier(1) })) }
  })
}

export function checked(snapshot: Snapshot) {
  requirePrice(Number.isSafeInteger(snapshot.updated) && snapshot.updated > 0 && Array.isArray(snapshot.prices))
  const prices = snapshot.prices
  requirePrice(prices.filter(p => p.source === 'zen').length >= 50 && prices.some(p => p.source === 'deepseek' && p.bands?.length))
  requirePrice(new Set(prices.map(priceId)).size === prices.length)
  for (const p of prices) requirePrice((p.source === 'deepseek' || p.source === 'zen') && typeof p.name === 'string' &&
    typeof p.id === 'string' && /^[\w./:-]+$/.test(p.id) && validRule(p))
  return snapshot
}
