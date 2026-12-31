import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ProviderIcon } from '../model-manager/icon.tsx'
import { add, dayKey, empty, offsetDay, trend, type Route, type Row, type Totals } from './report.ts'
import type { UsageText } from './locales.ts'
import type { Price, Rule, ServiceTier } from './prices.ts'

export type Text = { t: UsageText }
export const isPrice = (rule?: Rule | Price): rule is Price => !!rule && 'offers' in rule
export const source = (price: Price) => price.publisher
export const modeLabel = (mode: ServiceTier, t: UsageText) => t(mode === 'priority' ? 'fast' : mode)
export const serviceLabel = (row: Row, t: UsageText) => row.serviceTier ? modeLabel(row.serviceTier,t)
  : isPrice(row.rule) ? t('assumed') : '—'
export const account = (r: Route, t: UsageText) => r.name || (r.missing ? t('missing') + ' · ' + r.account.slice(-6) : t('original'))
export const compact = (v: number) => v >= 1e9 ? +(v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? +(v / 1e6).toFixed(2) + 'M'
  : v >= 1e3 ? +(v / 1e3).toFixed(2) + 'K' : String(v)
export const pct = (n: number, d: number) => d ? +(100 * n / d).toFixed(1) + '%' : '—'
export const numbers = ['input', 'output', 'read', 'write'] as const
export const local = (date: number) => new Date(date).toLocaleString()
export type Exchange = number | undefined
export const money = (usd: number | undefined, fx: Exchange) => {
  if (usd == null) return '—'
  const value = usd * (fx ?? 1)
  if (!Number.isFinite(value) || (fx !== undefined && fx <= 0)) return '—'
  return (fx !== undefined ? '¥' : '$') + (value > 0 && value < 0.000001 ? '<0.000001' :
    value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: value < 0.01 ? 6 : 4 }))
}
export const cost = (s: Totals, fx: Exchange) => money(s.unknown && s.requests === s.unknown ? undefined : s.cost, fx)
export const tierName = (row: Row, t: UsageText) => row.cost == null ? t('none') :
  (row.band == null ? row.tier?.above ? '' : t('base') : t(row.band ? 'peak' : 'off')) +
  (row.tier?.above ? ' >' + compact(row.tier.above) : '')

export function Brand({ route, t }: { route: Route } & Text) {
  const name = route.family.name || t('unknown')
  return <span className="ou-brand" title={route.entry}><ProviderIcon id={route.family.id} name={name} size={20} />{name}</span>
}

export function Dialog({ title, close, children }: { title: string; close(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog className="ou-dialog" ref={ref} aria-label={title} onCancel={event=>{event.preventDefault(); close()}}>
    <div className="ou-line"><strong>{title}</strong><button className="ou-btn" onClick={close}>×</button></div>
    {children}
  </dialog>
}
export function Pages({ index, count, change, t }: { t(key: 'prev'|'next'): string; index: number; count: number; change(n: number): void }) {
  return count > 1 ? <div className="ou-pages">
    <button className="ou-btn" aria-label={t('prev')} disabled={!index} onClick={() => change(index-1)}>‹</button>
    {index+1} / {count}
    <button className="ou-btn" aria-label={t('next')} disabled={index>=count-1} onClick={() => change(index+1)}>›</button>
  </div> : null
}

type Metric = 'total' | 'cost' | 'requests'
type Calendar = Text & { history: Row[]; selectDay(day: string): void; fx: Exchange }
function summaryText(key: string, sum: Totals, t: UsageText, fx: Exchange) {
  return key + ' · ' + sum.total.toLocaleString() + ' tokens · ' + sum.requests + ' ' + t('requests') + ' · ' + cost(sum,fx)
}

export function Trend({ rows, start, end, t, fx, history, selectDay, summary }: Calendar & { rows: Row[]; start: Date; end: Date; summary: Totals }) {
  const [selected, set] = useState<Metric>('total')
  const metric = selected === 'cost' && Number.isNaN(fx) ? 'total' : selected
  const points = useMemo(() => trend(rows, start, end), [rows, start.getTime(), end.getTime()])
  const max = Math.max(...points.map(([,sum]) => sum[metric]), 0)
  const [hover, highlight] = useState<number>()
  const point = hover == null ? undefined : points[hover]
  const amount = (n: number) => metric === 'cost' ? money(n, fx) : compact(n)
  const label = (k: string) => k.includes(':') ? k : k.slice(5).length === 5 ? k.slice(5) : k
  const interval = Math.ceil(points.length / 8)
  const year = Number.isFinite(end.getTime()) ? end.getFullYear() : new Date().getFullYear()
  return <section className="ou-box ou-trend">
    <div className="ou-line"><strong>{t('trend')} <small> · {t(points[0]?.[0].includes(':') ? 'perHour' : points[0]?.[0].length === 7 ? 'perMonth' : 'perDay')}</small></strong>
      <div className="ou-tabs">{(['total','requests','cost'] as const).map(m => <button key={m} disabled={m==='cost' && Number.isNaN(fx)} aria-pressed={metric===m} onClick={() => set(m)}>{t(m==='total'?'tokens':m)}</button>)}</div>
    </div>
    <div className="ou-caption">{point ? summaryText(point[0],point[1],t,fx) :
      <>{metric === 'total' && numbers.map(n => <span key={n}><i className={'ou-'+n}/>{t(n)} <b title={summary[n].toLocaleString()}>{compact(summary[n])}</b></span>)}</>}</div>
    <div className="ou-plot">
      <div className="ou-axis"><span>{amount(max)}</span><span>{max ? amount(max/2) : ''}</span><span>0</span></div>
      <div className="ou-bars" onMouseLeave={() => highlight(undefined)}>
        {points.map(([key,sum],i) => <div key={key} className="ou-column" onMouseEnter={() => highlight(i)}
          title={key + ' · ' + (metric==='cost' ? cost(sum,fx) : amount(sum[metric]))}>
          <div className="ou-bar" style={{ height: max ? (100*sum[metric]/max)+'%' : 0 }}>
            {metric === 'total' && numbers.map(n => <div key={n} className={'ou-'+n} style={{ flex: sum[n] }} />)}
          </div>
          {i%interval === 0 && <small>{label(key)}</small>}
        </div>)}
      </div>
    </div>
    <Activity key={year} language={document.documentElement.lang} history={history} t={t} year={year} metric={metric} fx={fx} selectDay={selectDay}/>
  </section>
}

const levels = [0,1,2,3,4]
const Activity = memo(function Activity({ history, t, year, metric, fx, selectDay, language }: Calendar & { year: number; metric: Metric; language: string }) {
  const [selected, choose] = useState(year)
  const [hover, highlight] = useState('')
  const currentYear = new Date().getFullYear()
  const { years, days } = useMemo(() => {
    const years = new Set([year,currentYear,selected])
    const days = new Map<string, Totals>()
    for (const row of history) {
      const date = new Date(row.time)
      years.add(date.getFullYear())
      if (date.getFullYear() !== selected) continue
      const key = dayKey(date)
      days.set(key, add(days.get(key) ?? empty(), row))
    }
    return { years, days }
  }, [history,year,selected,currentYear])
  let max = 0
  for (const stats of days.values()) max = Math.max(max,stats[metric])
  const start = new Date(selected,0,1)
  const month = new Intl.DateTimeFormat(language || undefined,{month:'short'})
  const weekday = new Intl.DateTimeFormat(language || undefined,{weekday:'short'})
  let columns = 0
  const cells = []
  const labels = []
  for (let i = 0; i < 366; i++) {
    const date = offsetDay(start,i)
    if (date.getFullYear() !== selected) break
    const key = dayKey(date)
    const stats = days.get(key)
    const value = stats?.[metric] ?? 0
    const level = value ? Math.ceil((levels.length-1)*Math.sqrt(value/max)) : 0
    const column = Math.floor((i+start.getDay())/7)+2
    columns = column - 1
    if (date.getDate() === 1) labels.push(<small key={key} style={{ gridColumn: column, gridRow:1 }}>{month.format(date)}</small>)
    if (i<7 && [1,3,5].includes(date.getDay())) labels.push(
      <small className="ou-weekday" key={'day'+i} style={{gridColumn:1,gridRow:date.getDay()+2}}>{weekday.format(date)}</small>)
    const style = {gridRow:date.getDay()+2,gridColumn:column}
    cells.push(stats ? <button key={key} data-day={key} data-level={level} style={style}
      data-unpriced={metric==='cost' && stats.unknown===stats.requests}
      aria-label={summaryText(key,stats,t,fx)} onMouseEnter={()=>highlight(key)} onMouseLeave={()=>highlight('')}
      onFocus={()=>highlight(key)} onBlur={()=>highlight('')} onClick={()=>selectDay(key)}/>
      : <span key={key} data-level="0" style={style}/>)
  }
  const stats = days.get(hover)
  return <section className="ou-year">
    <div className="ou-line">
      <strong>{t('year')} <small> · {t(metric==='total'?'tokens':metric)}</small></strong>
      <span className="ou-day-info">{stats ? summaryText(hover,stats,t,fx) : t('dayHint')}</span>
      <div className="ou-scale">{t('less')}{levels.map(n=><i key={n} data-level={n}/>)}{t('more')}</div>
      <select aria-label={t('year')} value={selected} onChange={e=>choose(Number(e.target.value))}>
        {[...years].sort((a,b)=>b-a).map(y=><option key={y}>{y}</option>)}
      </select>
    </div>
    <div className="ou-calendar" style={{gridTemplateColumns:'max-content repeat('+columns+',minmax(0,1fr))'}}>{labels}{cells}</div>
  </section>
})
