import { MediaRow } from './media-view.tsx'
import { useEffect, useMemo, useState } from 'react'
import { ProviderIcon } from '../model-manager/icon.tsx'
import { account, Brand, compact, Dialog, isPrice, modeLabel, numbers, source, type Text } from './components.tsx'
import { defaultWriteTTL, withDefaultWrite, supportsService, activeOffer, indexPrices, matchPrice, minuteMs, priceId, tiersAt, validRule, type Choice, type Price, type Pricing, type Rule, type Tier } from './prices.ts'
import type { Offer } from '../model-catalog/pricing.ts'
import type { Route } from './report.ts'

const clock = (m: number) => String(Math.floor(m/60)).padStart(2,'0') + ':' + String(m%60).padStart(2,'0')
const title = (p: Price) => source(p) + ' · ' + p.id
const textMatch = (term: string, ...fields: string[]) => fields.join(' ').toLowerCase().includes(term.trim().toLowerCase())

function searchable(p: Price, term: string) {
  return textMatch(term,p.id,p.name,source(p),...p.aliases ?? [],...Object.values(p.serviceAliases ?? {}).flat())
}

const publisherIcons: Record<string,string> = {
  Amazon: 'amazon-bedrock', 'Mistral AI': 'mistral', 'TypeSafe AI': 'typesafe',
}
const publisherIcon = (name: string) => publisherIcons[name] ?? name.toLowerCase().replace(/[. ]/g,'')
const summaryOffer = (price: Price, now: number) =>
  price.offers.find(o=>o.mode==='standard' && !o.services && activeOffer(o,now))

function PricingHelp({ label, children }: { label: string; children: string }) {
  return <span className="ou-help">
    <button type="button" aria-label={label} aria-description={children}>
      <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
        <circle cx="8" cy="8" r="6"/><path d="M8 7.25V11M8 5v1"/>
      </svg>
    </button>
    <span role="tooltip">{children}</span>
  </span>
}

function Rates({ tier, summary, columns = numbers, t }: Text & { tier?: Tier; summary?: boolean; columns?: readonly typeof numbers[number][] }) {
  function writePrices(prices: NonNullable<Tier['writeByTTL']>) {
    const write = prices[defaultWriteTTL]
    if (summary) return write === undefined ? <span>{t('ttl')}</span> : <span><small>{defaultWriteTTL}</small> {write}</span>
    return Object.entries(prices).map(([ttl,n])=><span key={ttl}>
      <small>{ttl}{write !== undefined && ' · '+t(ttl===defaultWriteTTL?'ttlDefault':'ttlReference')}</small> {n}
    </span>)
  }
  return columns.map(k => <td key={k} className="ou-rate">
    {k==='write' && tier?.writeByTTL ? writePrices(tier.writeByTTL) : tier?.rates[numbers.indexOf(k)] ?? '—'}
    {k==='output' && tier?.thinkingOutput !== undefined && <small>{t('thinkingRate')} · {tier.thinkingOutput}</small>}
  </td>)
}

// Group equal time bands only when their applicable days and prices also match.
// 仅在星期和费率完全一致时合并时段，保留不同入口与币种。
function periods(rule: Rule, t: Text['t']) {
  if (!rule.bands) return [{tiers:rule.tiers, label:''}]
  const groups = new Map<string,{days:number[]; tiers:Tier[]; windows:string[]}>()
  for (const {days,start,end,tiers} of rule.bands) {
    const key = JSON.stringify([days,tiers])
    const group = groups.get(key) ?? {days,tiers,windows:[]}
    group.windows.push(clock(start)+'–'+clock(end))
    groups.set(key,group)
  }
  const weekday = new Intl.DateTimeFormat(document.documentElement.lang || undefined,{weekday:'short',timeZone:'UTC'})
  const day = (d:number) => weekday.format(new Date(Date.UTC(2023,0,1+d)))
  const zone = (rule.offset! < 0 ? '−' : '+') + clock(Math.abs(rule.offset!))
  return [{tiers:rule.tiers, label:t('off')}, ...[...groups.values()].map(({days,tiers,windows})=>{
    const week = days.length>1 && days.every((d,i)=>d===days[0]!+i)
      ? day(days[0]!)+'–'+day(days.at(-1)!) : days.map(day).join(', ')
    return {tiers,label:t('peak'), schedule:[week, ...windows, 'UTC'+zone].join(' · ')}
  })]
}

const effective = (time: number) => new Date(time).toLocaleString(document.documentElement.lang || undefined,
  {year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})

function PriceDetails({ rule, t, preview }: Text & { rule: Rule | Price; preview?: boolean }) {
  const offers: (Rule & Partial<Offer>)[] = isPrice(rule) ? rule.offers : [rule]
  const sources = new Map(offers.filter(o=>o.url).map(o=>[o.url,o.currency]))
  const schedules = new Set<string>()
  const lines = offers.flatMap(offer=>periods(offer,t).flatMap(period=>{
    if ('schedule' in period && period.schedule) schedules.add(period.schedule)
    return period.tiers.map((tier,i)=>({
      offer, label:period.label, tier, upper:period.tiers[i+1]?.above ?? offer.maxPrompt,
    }))
  }))
  const segmented = lines.some(line=>line.upper || line.tier.above)
  const columns = numbers.filter((key,i)=>lines.some(({tier})=>tier.rates[i]!==null || key==='write' && tier.writeByTTL))
  const showRates = preview || lines.length>1 || lines.some(({offer,tier})=>
    tier.writeByTTL || offer.services || offer.maxPrompt || offer.from || offer.until || offer.mode!=='standard')
  const aliases = isPrice(rule) ? [rule.aliases?.join(', '),
    ...Object.entries(rule.serviceAliases ?? {}).map(([key,ids])=>key+' · '+ids.join(', '))].filter(Boolean) : []
  return <div className="ou-price-details">
    {isPrice(rule) && <div className="ou-line ou-price-meta">
      {!preview && <b>{rule.id}</b>}
      {!!aliases.length && <span>{t('aliases')} · {aliases.join(' / ')}</span>}
      <div className="ou-line ou-push">{[...sources].map(([url,unit])=>
        <a key={url} className="ou-link" href={url} target="_blank" rel="noreferrer">
          {t('publisherPage')}{sources.size>1 && ' · '+unit} ↗
        </a>)}</div>
    </div>}
    {showRates && <div className="ou-scroll"><table className="ou-levels">
      <thead><tr><th>{t('window')}</th>{segmented && <th>{t('tier')}</th>}
        {columns.map(k=><th className="ou-rate" key={k}>{t(k)}</th>)}</tr></thead>
      <tbody>{lines.map(({offer:o,label,tier,upper},i)=><tr key={i}>
        <td>{[o.currency, o.mode && modeLabel(o.mode,t),label || (!o.mode && t('allDay'))].filter(Boolean).join(' · ')}
          {o.services && <span className="ou-effective">{o.services.join(', ')}</span>}
          {(o.from || o.until) && <span className="ou-effective">
            {o.from && t('from')+' '+effective(o.from)} {o.until && t('beforeRate')+' '+effective(o.until)}
          </span>}
        </td>
        {segmented && <td>{tier.above ? '> '+tier.above.toLocaleString() : !upper && '—'}{upper && (tier.above ? ' … ' : '≤ ')+upper.toLocaleString()}</td>}
        <Rates tier={tier} columns={columns} t={t}/>
      </tr>)}</tbody>
    </table></div>}
    {schedules.size>0 && <p>{t('peak')} · {[...schedules].join(' / ')}　{t('schedule')}</p>}
  </div>
}

function PriceRow({price,now,t}: Text & {price: Price; now: number}) {
  const [expanded,toggle] = useState(false)
  const offer = summaryOffer(price,now) ?? price.offers.find(o=>o.mode==='standard' && activeOffer(o,now))
  const tiers = offer && tiersAt(offer,now)
  const upper = tiers?.[1]?.above ?? offer?.maxPrompt
  const subtitle = [offer?.currency, offer?.services?.join(', '), offer?.bands && t(tiers===offer.tiers?'off':'peak'),
    upper && '≤ '+compact(upper)].filter(Boolean).join(' · ')
  return <tbody className="ou-price">
    <tr className="ou-price-row" data-expanded={expanded} onClick={()=>toggle(!expanded)}>
      <td><button type="button" aria-expanded={expanded}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
          <path d="M6 3.5 10.5 8 6 12.5"/>
        </svg>{price.name}
      </button></td>
      <td><span className="ou-brand" title={price.publisher}><ProviderIcon id={publisherIcon(price.publisher)} name={price.publisher} size={20}/>{price.publisher}</span></td>
      <td>{subtitle || '—'}</td>
      <Rates tier={tiers?.[0]} summary t={t}/>
    </tr>
    {expanded && <tr className="ou-expanded"><td colSpan={3+numbers.length}><PriceDetails rule={price} t={t}/></td></tr>}
  </tbody>
}

export function PriceList({ data, t, busy, sync }: Text & { data: Pricing; busy: boolean; sync(): void }) {
  const [query, search] = useState('')
  const [media, setMedia] = useState(false)
  const [kind, setKind] = useState('')
  const [now, setNow] = useState(Date.now)
  useEffect(()=>{
    // Time bands change on minute boundaries. Recheck on return from a background tab.
    // 时段按整分钟切换，后台页恢复时重新计算当前档位。
    const update = () => setNow(Date.now())
    const timer = setTimeout(update,minuteMs-Date.now()%minuteMs)
    document.addEventListener('visibilitychange',update)
    return ()=>{ clearTimeout(timer); document.removeEventListener('visibilitychange',update) }
  },[now])
  const catalog = data.media ?? []
  const filtered = media ? catalog.filter(p=>(!kind || p.publisher===kind) && textMatch(query,p.id,p.name,p.publisher,...p.aliases ?? [])) : []
  const list = media ? [] : data.prices.filter(p => (!kind || source(p)===kind) && searchable(p,query))
  return <section className="ou-box ou-pricing">
    <div className="ou-line ou-filters ou-inset">
      {!!catalog.length && <div className="ou-tabs">{[false,true].map(value=><button key={String(value)} aria-pressed={media===value}
        onClick={()=>{ setMedia(value); setKind(''); search('') }}>{t(value?'media':'textRates')}</button>)}</div>}
      <input type="search" aria-label={t('search')} placeholder={t('search')} value={query} onChange={e=>search(e.target.value)} />
      <select aria-label={t('origin')} value={kind} onChange={e=>setKind(e.target.value)}>
        <option value="">{t('allPublishers')}</option>
        {[...new Set(media ? catalog.map(p=>p.publisher) : data.prices.map(source))].sort().map(name=><option key={name}>{name}</option>)}
      </select>
      <span className="ou-pricing-info">{media?t('basePrice'):t('baseRate')+' / '+t('perMillion')}
        <PricingHelp label={t('pricingHelp')}>{media?t('mediaHelp'):t('notice')}</PricingHelp>
      </span>
      <span className="ou-push" title={t('last')+' · '+effective(data.updated)}>{data.version}</span>
      <button className="ou-btn" disabled={busy} onClick={sync}>{t('sync')}</button>
    </div>
    <div className="ou-scroll">
      {media ? <table className="ou-catalog ou-media"><thead><tr><th>{t('model')} · {filtered.length}</th><th>{t('origin')}</th><th>{t('quantityLabel')}</th><th>{t('meterUnit')}</th></tr></thead>
        {filtered.map(p=><MediaRow price={p} key={p.id} t={t}/>)}
      </table> : <table className="ou-catalog"><thead><tr><th>{t('model')} · {list.length}</th><th>{t('origin')}</th><th>{t('rateBasis')}</th>
        {numbers.map(k=><th className="ou-rate" key={k}>{t(k)}</th>)}</tr></thead>
        {list.map(price=><PriceRow price={price} now={now} t={t} key={priceId(price)}/>)}
      </table>}
      {!filtered.length && !list.length && <p className="ou-empty">{t('empty')}</p>}
    </div>
  </section>
}

export type Save = (key: string, choice: Choice | null, revision: string) => Promise<'ok' | 'conflict' | 'error'>
function Editor({ data, route, t, close, save }: Text & { data: Pricing; route: Route; close(): void; save: Save }) {
  const [revision] = useState(data.revision)
  const [term, search] = useState('')
  const [choice, choose] = useState(route.choice ? 'ref' in route.choice ? route.choice.ref : 'custom' : '')
  // Only prefill the USD editor from a current USD offer.
  // 自定义框只接受美元，避免把人民币费率直接套用作美元。
  const initial = isPrice(route.rule) ? summaryOffer(route.rule,Date.now()) : route.rule
  const usd = initial && 'currency' in initial && initial.currency!=='USD' ? undefined : initial
  const [draft, change] = useState(() => (usd?.tiers ?? [{ above: 0, rates: [0,0,0,0] }]).map(tier =>
    [tier.above,...withDefaultWrite(tier).rates].map(n=>String(n ?? ''))))
  const [saving, setSaving] = useState(false)
  const [error, fail] = useState<'conflict' | 'error'>()
  const table = useMemo(() => indexPrices(data.prices), [data.prices])
  const selected = choice === 'custom' ? undefined : matchPrice(route.service,route.model,table,choice ? {ref:choice} : undefined)
  const custom: Rule = { tiers: draft.map(([above,...nums])=>({ above: above ? Number(above) : NaN,
    rates: nums.map((v,i)=>v ? Number(v) : i>1 ? null : NaN) as Tier['rates'] })) }
  const valid = choice === 'custom' ? validRule(custom) : !choice || !!selected
  const apply = async () => {
    if (!valid || saving) return
    setSaving(true)
    const outcome = await save(route.key, !choice ? null : choice==='custom' ? {custom} : { ref: choice }, revision)
    if (outcome === 'ok') close()
    else { fail(outcome); setSaving(false) }
  }
  const matches = data.prices.filter(p=>supportsService(p,route.service) && searchable(p,term))
  return <Dialog title={t('choice')} close={close}>
    <p className="ou-line"><Brand route={route} t={t}/>{account(route,t)} · <b>{route.model || t('unknown')}</b></p>
    <input type="search" placeholder={t('search')} aria-label={t('search')} value={term} onChange={e=>search(e.target.value)} />
    <div className="ou-options">
      <button aria-pressed={!choice} onClick={()=>choose('')}>{t('reset')}</button>
      <button aria-pressed={choice==='custom'} onClick={()=>choose('custom')}>{t('own')}</button>
      {matches.map(p=><button key={priceId(p)} aria-pressed={!!choice && selected===p} onClick={()=>choose(priceId(p))}>
        {p.id}<small>{source(p)}</small></button>)}
    </div>
    <div className="ou-line"><strong>{choice==='custom' ? t('own') : isPrice(selected) ? title(selected) : t('none')}</strong>
      <small className="ou-push">{t(choice==='custom'?'unit':'perMillion')}</small></div>
    {choice==='custom' ? <>
      <div className="ou-scroll"><table><thead><tr><th>{t('tier')}</th>{numbers.map(k=><th key={k}>{t(k)}</th>)}<th/></tr></thead>
        <tbody>{draft.map((line,i)=><tr key={i}>{line.map((v,k)=><td key={k}>
          {i===0 && k===0 ? t('base') : <input type="number" step="any" min="0" value={v} aria-label={t(k?numbers[k-1]!:'tier')}
            onChange={e=>change(draft.map((r,j)=>j===i?r.map((x,c)=>k===c?e.target.value:x):r))}/>}
        </td>)}<td>{!!i && <button className="ou-link" onClick={()=>change(draft.filter((_,j)=>i!==j))}>{t('remove')}</button>}</td></tr>)}</tbody>
      </table></div>
      <button className="ou-link" onClick={()=>change([...draft,['',...draft.at(-1)!.slice(1)]])}>＋ {t('addTier')}</button>
      {!valid && <p role="alert">{t('invalid')}</p>}
    </> : selected && <PriceDetails rule={selected} preview t={t}/>}
    {error && <p role="alert">{t(error)}</p>}
    <footer><button className="ou-btn" onClick={close}>{t('cancel')}</button>
      <button className="ou-btn ou-primary" disabled={!valid || saving} onClick={apply}>{t('save')}</button></footer>
  </Dialog>
}

export function Matching({ data, routes, save, t }: Text & { data: Pricing; routes: Route[]; save: Save }) {
  const [query, search] = useState('')
  const [only, filter] = useState(false)
  const [editing, edit] = useState<Route>()
  const visible = routes.filter(r=>(!only || !r.rule) && textMatch(query, r.model,r.family.name,account(r,t),r.entry))
    .sort((a,b)=>Number(!!a.rule)-Number(!!b.rule))
  return <>
    <div className="ou-line ou-filters ou-box ou-inset ou-mapping"><input type="search" placeholder={t('search')} aria-label={t('search')} value={query} onChange={e=>search(e.target.value)} />
      <label><input type="checkbox" checked={only} onChange={e=>filter(e.target.checked)} />{t('only')}</label>
      <PricingHelp label={t('mapping')}>{t('mapHelp')}</PricingHelp>
    </div>
    <section className="ou-box ou-scroll"><table>
      <thead><tr><th>{t('provider')}</th><th>{t('account')}</th><th>{t('model')}</th><th>{t('reference')}</th><th>{t('rule')}</th><th/></tr></thead>
      <tbody>{visible.map(r=><tr key={r.key}><td><Brand t={t} route={r}/><small>{r.entry}</small></td>
        <td>{account(r,t)}</td><td><b>{r.model || t('unknown')}</b></td>
        <td>{isPrice(r.rule) ? title(r.rule) : r.rule ? t('own') : r.choice ? t('ruleMissing') : '—'}</td>
        <td><span className="ou-tag" data-warn={!r.rule}>{t(!r.rule?'none':r.choice?'manual':'auto')}</span></td>
        <td><button className="ou-link" onClick={()=>edit(r)}>{t('edit')}</button></td></tr>)}</tbody>
    </table>{!visible.length && <p className="ou-empty">{t('empty')}</p>}</section>
    {editing && <Editor route={editing} data={data} t={t} close={()=>edit(undefined)} save={save}/>}
  </>
}
