import { useState } from 'react'
import { account, Brand, Dialog, isPrice, local, numbers, source, type Text } from './components.tsx'
import { matchPrice, priceId, validRule, type Choice, type Price, type Pricing, type Rule, type Tier } from './prices.ts'
import type { Route } from './report.ts'

const clock = (m: number) => String(Math.floor(m/60)).padStart(2,'0') + ':' + String(m%60).padStart(2,'0')
const title = (p: Price) => source(p) + ' · ' + p.id
const textMatch = (term: string, ...fields: string[]) => fields.join(' ').toLowerCase().includes(term.trim().toLowerCase())

function rows(rule: Rule, t: Text['t'], price?: Price) {
  const length = rule.tiers.length + (rule.bands?.reduce((n,b) => n+b.tiers.length,0) ?? 0)
  const tierRows = (tiers: Tier[], band: string) => tiers.map(({above,rates},i) => <tr key={band+above}>
    {price && tiers === rule.tiers && !i && <><td rowSpan={length}><b>{price.name}</b><small>{price.id}</small></td>
      <td rowSpan={length}>{source(price)}</td></>}
    <td>{band}</td><td>{above ? '> '+above.toLocaleString() : tiers[1] ? '≤ '+tiers[1].above.toLocaleString() : '—'}
      {above > 0 && tiers[i+1] && ' … '+tiers[i+1]!.above.toLocaleString()}</td>
    {rates.map((r,i) => <td key={i}>{r ?? '—'}</td>)}</tr>)
  return <>{tierRows(rule.tiers, t(rule.bands ? 'off':'allDay'))}
    {rule.bands?.map(b=>tierRows(b.tiers, t('peak')+' '+clock(b.start)+'–'+clock(b.end)))}</>
}

export function PriceList({ data, t, busy, sync }: Text & { data: Pricing; busy: boolean; sync(): void }) {
  const [query, search] = useState('')
  const [kind, setKind] = useState('')
  const list = data.prices.filter(p => (!kind || p.source===kind) && textMatch(query, p.id,p.name,source(p)))
  return <>
    <div className="ou-line ou-filters">
      <input type="search" aria-label={t('search')} placeholder={t('search')} value={query} onChange={e=>search(e.target.value)} />
      <select aria-label={t('origin')} value={kind} onChange={e=>setKind(e.target.value)}>
        <option value="">{t('origin')} · {data.prices.length}</option>
        <option value="zen">OpenCode Zen</option><option value="deepseek">DeepSeek</option>
      </select>
      <span className="ou-push">{t('last')} · {local(data.updated)}</span>
      <button className="ou-btn" disabled={busy} onClick={sync}>{t('sync')}</button>
    </div>
    <p>{t('notice')} {t('schedule')}</p>
    <section className="ou-box ou-scroll">
      <table><thead><tr><th>{t('model')} · {list.length}</th><th>{t('origin')}</th><th>{t('window')}</th><th>{t('tier')}</th>
        {numbers.map(k=><th key={k}>{t(k)}</th>)}</tr></thead>
        {list.map(price=><tbody className="ou-price" key={priceId(price)}>
          {rows(price,t,price)}
        </tbody>)}
      </table>
      {!list.length && <p className="ou-empty">{t('empty')}</p>}
    </section><p>{t('unit')}</p>
  </>
}

export type Save = (key: string, choice: Choice | null, revision: string) => Promise<'ok' | 'conflict' | 'error'>
function Editor({ data, route, t, close, save }: Text & { data: Pricing; route: Route; close(): void; save: Save }) {
  const [revision] = useState(data.revision)
  const [term, search] = useState('')
  const [choice, choose] = useState(route.choice ? 'ref' in route.choice ? route.choice.ref : 'custom' : '')
  const [draft, change] = useState(() => (route.rule?.tiers ?? [{ above: 0, rates: [0,0,0,0] }]).map(tier =>
    [tier.above,...tier.rates].map(n=>String(n ?? ''))))
  const [saving, setSaving] = useState(false)
  const [error, fail] = useState<'conflict' | 'error'>()
  const table = new Map(data.prices.map(p=>[priceId(p),p]))
  const selected = choice === 'custom' ? undefined : choice ? table.get(choice) : matchPrice(route.service,route.model,table)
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
  const matches = data.prices.filter(p=>textMatch(term, p.name,p.id,source(p)))
  return <Dialog title={t('choice')} close={close}>
    <p className="ou-line"><Brand route={route} t={t}/>{account(route,t)} · <b>{route.model || t('unknown')}</b></p>
    <input type="search" placeholder={t('search')} aria-label={t('search')} value={term} onChange={e=>search(e.target.value)} />
    <div className="ou-options">
      <button aria-pressed={!choice} onClick={()=>choose('')}>{t('reset')}</button>
      <button aria-pressed={choice==='custom'} onClick={()=>choose('custom')}>{t('own')}</button>
      {matches.map(p=><button key={priceId(p)} aria-pressed={choice===priceId(p)} onClick={()=>choose(priceId(p))}>
        {p.id}<small>{source(p)}</small></button>)}
    </div>
    <div className="ou-line"><strong>{choice==='custom' ? t('own') : isPrice(selected) ? title(selected) : t('none')}</strong>
      <small className="ou-push">{t('unit')}</small></div>
    {choice==='custom' ? <>
      <div className="ou-scroll"><table><thead><tr><th>{t('tier')}</th>{numbers.map(k=><th key={k}>{t(k)}</th>)}<th/></tr></thead>
        <tbody>{draft.map((line,i)=><tr key={i}>{line.map((v,k)=><td key={k}>
          {i===0 && k===0 ? t('base') : <input type="number" step="any" min="0" value={v} aria-label={t(k?numbers[k-1]!:'tier')}
            onChange={e=>change(draft.map((r,j)=>j===i?r.map((x,c)=>k===c?e.target.value:x):r))}/>}
        </td>)}<td>{!!i && <button className="ou-link" onClick={()=>change(draft.filter((_,j)=>i!==j))}>{t('remove')}</button>}</td></tr>)}</tbody>
      </table></div>
      <button className="ou-link" onClick={()=>change([...draft,['',...draft.at(-1)!.slice(1)]])}>＋ {t('addTier')}</button>
      {!valid && <p role="alert">{t('invalid')}</p>}
    </> : selected && <div className="ou-scroll"><table><thead><tr><th>{t('window')}</th><th>{t('tier')}</th>
      {numbers.map(k=><th key={k}>{t(k)}</th>)}</tr></thead><tbody>{rows(selected,t)}</tbody></table></div>}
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
    <div className="ou-line ou-filters"><input type="search" placeholder={t('search')} aria-label={t('search')} value={query} onChange={e=>search(e.target.value)} />
      <label><input type="checkbox" checked={only} onChange={e=>filter(e.target.checked)} />{t('only')}</label></div>
    <p>{t('mapHelp')}</p>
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
