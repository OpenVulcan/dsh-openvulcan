import type { Route, Quote } from './contracts.ts'
import type { Preference } from './team-types.ts'

// The owner ranks capability. Unknown prices are not free and stale prices do not win on price.
// 能力顺序由用户指定，不把缺失价格视作免费，也不按过期价格抢占候选。
export function chooseRoute(
  pool: Route[],
  preference: Preference,
  complex: boolean,
  quote: (r: Route) => Quote | undefined
) {
  const strongest = pool[0]!
  if (preference === 'quality' || (preference === 'balanced' && complex) || pool.length <= 1) return strongest
  const ranked = pool.map((route, index) => ({ route, index, q: quote(route) })).filter((x) => x.q && !x.q.stale)
  const cost = (q: Quote) => q.input + q.output
  if (!ranked.length) return strongest
  const lowest = Math.min(...ranked.map((x) => cost(x.q!)))
  return ranked.find((x) => cost(x.q!) <= lowest * (preference === 'balanced' ? 1.25 : 1))!.route
}
