import { MediaDetails, mediaAction } from './media-view.tsx'
import { useSyncExternalStore, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { accounts } from '../model-manager/accounts.tsx'
import type { AccountDirectory } from '../accounts/contracts.ts'
import { SettingsTabs } from '../settings/tabs.tsx'
import { defaultExchange, defaultWriteTTL, usagePath, type Pricing } from './prices.ts'
import type { HistoryReply, ScanProgress } from './history.ts'
import { receivePages, type UsagePage as UsagePageData } from './wire.ts'
import { add, createRater, dayKey, directoryKey, empty, groups, mergeHistory, offsetDay, type Blocks, type GroupBy, type Result, type Row, type Totals } from './report.ts'
import { account, Brand, compact, cost, Dialog, isPrice, local, money, numbers, Pages, pct, serviceLabel, source, tierName, Trend, type Exchange, type Text } from './components.tsx'
import { Matching, PriceList } from './pricing.tsx'
import styles from './usage.css'

const ranges = ['now','week','month','all','custom'] as const
const botKinds = ['botMain','botAgent','botGroup','botTask','botAutomation','botService'] as const
const tabs = ['overview','mapping','prices','manage'] as const
const limit = 30
type Mode = GroupBy | 'recent'
const modes: Mode[] = ['recent','models','providers','accounts']

function Details({ rows, t, fx, sum, bot }: Text & { bot: boolean; rows: Row[]; fx: Exchange; sum: Totals }) {
  const [mode, show] = useState<Mode>('recent')
  const [merge, toggle] = useState(false)
  const [page, change] = useState(0)
  const [current, detail] = useState<Row>()
  useEffect(() => { detail(undefined) }, [rows])
  const buckets = useMemo(()=>mode === 'recent' ? [] : groups(rows, mode, merge),[rows,mode,merge])
  const count = mode === 'recent' ? rows.length : buckets.length
  const pages = Math.ceil(count/limit)
  const pos = Math.max(0, Math.min(page, pages-1))
  const start = pos * limit
  const model = mode === 'models' || mode === 'recent'
  const name = mode === 'accounts' || mode === 'recent' || (mode === 'models' && !merge)
  return <section className="ou-box">
    <div className="ou-line ou-inset">
      <div className="ou-tabs">{(bot ? [...modes, 'botRuns' as const] : modes).map(m=><button key={m} data-mode={m} aria-pressed={mode===m}
        onClick={()=>{show(m);change(0)}}>{t(m)}{m===mode && <small> {count}</small>}</button>)}</div>
      {mode==='models' && <label><input type="checkbox" checked={merge} onChange={e=>{toggle(e.target.checked);change(0)}}/>{t('merge')}</label>}
      <Pages index={pos} count={pages} change={change} t={t}/>
    </div>
    <div className="ou-scroll">
      <table>
        <thead><tr>
          {mode==='recent' && <th>{t('time')}</th>}<th>{t(mode==='botRuns'?'botRuns':'provider')}</th>{name && <th>{t('account')}</th>}
          {model && <th>{t('model')}</th>}
          {mode==='recent' ? <><th>{t('effort')}</th><th>{t('speedTier')}</th></> : <th>{t('requests')}</th>}
          <th>{t('cost')}</th>{numbers.map(n=><th key={n}>{t(n)}</th>)}<th>{t('tokens')}</th>
          {mode==='recent'? <><th>{t('speed')}</th><th>{t('latency')}</th></>:<th>{t('share')}</th>}
        </tr></thead>
        <tbody>{mode==='recent' ? rows.slice(start,start+limit).map((r,i)=><tr key={start+i} onClick={()=>detail(r)}>
          <td><button className="ou-link" title={local(r.time)}>{new Date(r.time).toLocaleTimeString(undefined,{hour12:false})}</button>
            <small>{dayKey(new Date(r.time))}{r.media?' · '+t(r.media.status==='failed'?'failedMedia':r.media.status):r.attempt?' · '+t('attempt'):''}</small></td>
          <td><Brand route={r} t={t}/></td><td>{account(r,t)}</td><td><b>{r.model || t('unknown')}</b>
            {r.media && <span className="ou-tag">{mediaAction(r.media.action,t)}</span>}
            {r.source === 'collaboration' && <> <span className="ou-tag">{t(r.botKind ?? 'botService')}{r.botRef && ' · ' + r.botRef.slice(0,8)}</span></>}
            {r.source === 'detection' && <> <span className="ou-tag">{t('detection')}</span></>}</td>
          <td>{r.media ? '—' : r.effort || '—'}</td><td>{serviceLabel(r,t)}</td><td title={tierName(r,t)}>{r.cost==null?t('none'):money(r.cost,fx)}</td>
          {numbers.map(n=><td key={n} title={r[n].toLocaleString()}>{compact(r[n])}</td>)}
          <td title={r.total.toLocaleString()}>{r.media && r.media.totalTokens == null ? '—' : compact(r.total)}</td>
          <td>{r.speed==null?'—':'≈'+Math.round(r.speed)+' tok/s'}</td><td>{r.latency==null?'—':'≈'+(r.latency/1000).toFixed(2)+' s'}</td>
        </tr>) : buckets.slice(start,start+limit).map(({sample:r,sum:s,key})=><tr key={key}>
          {mode==='botRuns' ? <td>{t(r.botKind ?? 'botService')}<small title={r.botRef}>{r.botRef?.slice(0,8) ?? t('botUnlinked')}</small></td> :
            <td><Brand route={r} t={t}/>{mode!=='providers' && <small>{r.entry}</small>}</td>}
          {name && <td>{account(r,t)}</td>}{model && <td>{r.model || t('unknown')}</td>}
          <td>{s.requests}</td><td>{cost(s,fx)}{!!s.unknown && <small>{s.unknown} {t('unpriced')}</small>}</td>
          {numbers.map(n=><td key={n}>{s[n].toLocaleString()}</td>)}<td><b>{s.total.toLocaleString()}</b></td>
          <td>{pct(s.total,sum.total)}<meter min={0} max={sum.total||1} value={s.total}/></td></tr>)}</tbody>
      </table>
      {!count && <p className="ou-empty">{t('empty')}</p>}
    </div>
    {current && <Dialog title={t('breakdown')} close={()=>detail(undefined)}>
      <div className="ou-line"><Brand route={current} t={t}/> {account(current,t)} · <b>{current.model || t('unknown')}</b></div>
      <dl>
        <dt>{t('time')}</dt><dd>{local(current.time)}</dd>
        <dt>{t('requestSource')}</dt><dd>{t(current.source ?? 'session')}</dd>
        {!current.media && <><dt>{t('speedTier')}</dt><dd>{serviceLabel(current,t)}</dd></>}
        {(current.estimatedContext != null || current.estimatedTools != null) && <><dt>{t('estimates')}</dt>
          <dd>{current.estimatedContext?.toLocaleString() ?? '—'} / {current.estimatedTools?.toLocaleString() ?? '—'} tokens</dd></>}
        <dt>{t('service')}</dt><dd>{current.entry || '—'}</dd>
        {!current.media && <><dt>{t('reference')}</dt><dd>{isPrice(current.rule)?source(current.rule)+' · '+current.rule.id:current.rule?t('own'):t('none')}</dd>
        <dt>{t('rule')}</dt><dd>{current.cost == null && isPrice(current.rule) ? t('noRate') : tierName(current,t)}</dd></>}
      </dl>
      {current.media?<MediaDetails row={current} t={t} fx={fx}/>:<table><thead><tr><th>{t('tokens')}</th><th>{current.offer?.currency ?? 'USD'} · {t('perMillion')}</th><th>{t('cost')}</th></tr></thead>
        <tbody>{numbers.map((n,i)=>{
          const unit = current.tier?.rates[i]
          const ttl = n==='write' && current.tier?.writeByTTL?.[defaultWriteTTL] !== undefined
          return <tr key={n}><td>{t(n)} · {current[n].toLocaleString()}</td><td>{unit??'—'}{ttl && ' ('+defaultWriteTTL+')'}</td>
            <td>{money(unit==null?undefined:unit*current[n]/1e6/current.divisor,fx)}</td></tr>
        })}</tbody></table>}
      <div className="ou-line"><strong>{current.media && current.media.totalTokens==null ? t('noTokens') : current.total.toLocaleString()+' tokens'}</strong><strong className="ou-push">{money(current.cost,fx)}</strong></div>
      {!current.media && <p>{t('hint')}</p>}
    </Dialog>}
  </section>
}

function Overview({ result, t, match, active, showBots, showMemory, invalidMatches, exchange, setExchange }: Text & {
  showBots: boolean; showMemory: boolean
  result: Result; match(): void; exchange: string; setExchange(value: string): void; active: boolean; invalidMatches?: boolean
}) {
  const [range, set] = useState<typeof ranges[number]>('week')
  const now = new Date()
  const [from, since] = useState(dayKey(offsetDay(now,-6)))
  const [to, until] = useState(dayKey(now))
  const [origin, setOrigin] = useState('')
  const [provider, select] = useState('')
  const [who, choose] = useState('')
  const [model, pick] = useState('')
  const [yuan, currency] = useState(false)
  const invalidFx = (!Number.isFinite(Number(exchange)) || Number(exchange)<0.01)
  const fx = invalidMatches || invalidFx ? NaN : yuan ? Number(exchange) : undefined
  const bot = origin === 'collaboration' && showBots
  const [kind, setKind] = useState('')
  const subset = useMemo(() => bot ? result.rows.filter(r => r.source === 'collaboration') : result.rows, [result,bot])
  const routes = useMemo(() => bot ? [...new Map(subset.map(r=>[r.key,r])).values()] : result.allRoutes, [result,bot,subset])
  const pool = routes.filter(r=>!provider || r.family.id===provider)
  const providers = new Map(routes.map(r=>[r.family.id,r.family.name]).filter(([id])=>!!id) as [string,string][])
  const people = new Map(pool.map(r=>[r.account, (r.entry || r.family.name) + ' · ' + account(r,t)]))
  const models = [...new Set(pool.filter(r=>!who || who===r.account).map(r=>r.model))].sort()
  useEffect(()=>{
    if ((origin === 'collaboration' && !showBots) || (origin === 'memory' && !showMemory)) setOrigin('')
    if (provider && !providers.has(provider)) { select(''); choose(''); pick('') }
    else if (who && !people.has(who)) { choose(''); pick('') }
    else if (model && !models.includes(model)) pick('')
  }, [result,provider,who,model,origin,showBots,showMemory])
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const filtered = useMemo(()=>!origin && !provider && !who && !model ? subset :
    subset.filter(r=>(!origin || (origin === 'media' && r.media) || origin===(r.source ?? 'session')) &&
      (!bot || !kind || kind === (r.botKind ?? 'botService')) &&
      (!provider || provider===r.family.id) && (!who || who===r.account) && (!model || model===r.model)),
    [subset,bot,kind,origin,provider,who,model])
  const begin = range==='custom' ? new Date(from+'T00:00:00') : range==='all' ? offsetDay(new Date(filtered.at(-1)?.time ?? now),0)
    : offsetDay(now, range==='now'?0:range==='week'?-6:-29)
  const end = range==='custom' ? new Date(to+'T00:00:00') : offsetDay(now,0)
  const invalidDates = range==='custom' && (!from || !to || from>to || to>dayKey(now) || dayKey(begin)!==from || dayKey(end)!==to)
  const first = begin.getTime(), exclusive = offsetDay(end,1).getTime()
  const rows = useMemo(()=>invalidDates ? [] : filtered.filter(r=>r.time>=first && r.time<exclusive),
    [filtered,first,exclusive,invalidDates,zone])
  const needsMatch = rows.some(r=>!r.media && r.cost==null)
  const sums = useMemo(()=>rows.reduce(add, empty()),[rows])
  const selectDay = useCallback((key: string)=>{ since(key); until(key); set('custom') },[])
  if (!active) return null
  return <>
    <div className="ou-filters ou-overview-filters ou-box ou-inset">
      <div className="ou-line ou-range"><div className="ou-tabs">{ranges.map(key=><button aria-pressed={range===key} key={key} onClick={()=>set(key)}>{t(key)}</button>)}</div>
      {range==='custom' && <><input aria-label={t('custom')} type="date" required aria-invalid={invalidDates} value={from} max={to} onChange={e=>since(e.target.value)}/>
        <input aria-label={t('custom')} type="date" required aria-invalid={invalidDates} value={to} min={from} max={dayKey(now)} onChange={e=>until(e.target.value)}/></>}</div>
      <div className="ou-selectors">
      <select aria-label={t('requestSource')} value={origin} onChange={e=>setOrigin(e.target.value)}>
        <option value="">{t('anySource')}</option>
        <option value="session">{t('session')}</option>
        <option value="media">{t('media')}</option>
        {showBots && <option value="collaboration">{t('collaboration')}</option>}
        {showMemory && <option value="memory">{t('memory')}</option>}
        <option value="detection">{t('detection')}</option></select>
      {bot && <select data-bot-kind aria-label={t('botType')} value={kind} onChange={e=>setKind(e.target.value)}>
        <option value="">{t('botAll')}</option>
        {botKinds.map(id=><option key={id} value={id}>{t(id)}</option>)}</select>}
      <select aria-label={t('provider')} value={provider} onChange={e=>{select(e.target.value);choose('');pick('')}}>
        <option value="">{t('anyProvider')}</option>{[...providers].map(([id,label])=><option key={id} value={id}>{label}</option>)}</select>
      <select aria-label={t('account')} value={who} onChange={e=>{choose(e.target.value);pick('')}}>
        <option value="">{t('anyAccount')}</option>{[...people].map(([id,label])=><option key={id} value={id}>{label}</option>)}</select>
      <select aria-label={t('model')} value={model} onChange={e=>pick(e.target.value)}>
        <option value="">{t('anyModel')}</option>{models.filter(Boolean).map(id=><option key={id}>{id}</option>)}</select></div>
      <div className="ou-line ou-exchange"><select aria-label={t('currency')} value={yuan?'CNY':'USD'} onChange={e=>currency(e.target.value==='CNY')}>
        <option>USD</option><option>CNY</option></select>
      <label title={t('fx')}>1 $ ≈ <input aria-label={t('fx')} type="number" required aria-invalid={invalidFx} min="0.01" step="any" value={exchange} onChange={e=>setExchange(e.target.value)}/> ¥</label></div>
    </div>
    {invalidFx && <p role="alert">{t('invalidFx')}</p>}
    {invalidDates ? <p role="alert">{t('invalidDates')}</p> : <>
    <section className="ou-box ou-stats">
      <div><span>{t('cost')}</span><b>{cost(sums,fx)}</b>{!!sums.unknown && (needsMatch ? <button className="ou-link" onClick={match}>{sums.unknown} {t('unpriced')} ↗</button> : <small>{sums.unknown} {t('unpriced')}</small>)}</div>
      <div><span>{t('requests')}</span><b>{sums.requests.toLocaleString()}</b></div>
      <div><span>{t('tokens')}</span><b title={sums.total.toLocaleString()}>{compact(sums.total)}</b></div>
      <div><span>{t('hit')}</span><b>{pct(sums.read,sums.input+sums.read+sums.write)}</b></div>
    </section>
    <Trend key={zone} rows={rows} start={begin} end={end} t={t} fx={fx} history={filtered} summary={sums} selectDay={selectDay}/>
    <Details bot={bot} key={JSON.stringify([origin,kind,provider,who,model,begin,end])} t={t} rows={rows} fx={fx} sum={sums}/>
    <p>{t('info')}</p>
    </>}
  </>
}

function request(body: object, signal?: AbortSignal) {
  return fetch(usagePath, { method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store', redirect: 'error', signal })
}

function ReadingUsage({ t }: Text) {
  const [scan, setScan] = useState<ScanProgress | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    const delay = 400
    async function observe() {
      try {
        if (!document.hidden) {
          const response = await request({ action: 'progress' }, controller.signal)
          if (!response.ok) return
          setScan(await response.json())
        }
      } catch { return } // The list request owns error reporting. 由主请求报告加载失败。
      if (!controller.signal.aborted) timer = setTimeout(observe, delay)
    }
    let timer = setTimeout(observe, delay)
    return () => { clearTimeout(timer); controller.abort() }
  }, [])
  const percent = scan && scan.total > 0 ? 100 * scan.completed / scan.total : undefined
  return <div className="ou-loading">
    <div className="ou-line"><span role="status">{t('wait')}</span>
      {scan && percent != null && <span className="ou-push">{scan.completed.toLocaleString()} / {scan.total.toLocaleString()} <b>{Math.floor(percent)}%</b></span>}
    </div>
    <div role="progressbar" aria-label={t('wait')} aria-valuemin={0} aria-valuemax={scan?.total} aria-valuenow={scan?.completed}>
      <div style={percent == null ? undefined : { width: percent + '%' }} />
    </div>
  </div>
}

function DataManagement({ t, result, cursor, disabled, reload, invalid }: Text & {
  result: Result; cursor?: string; disabled: boolean; reload(): Promise<unknown>; invalid?: boolean
}) {
  const [period, setPeriod] = useState('90')
  const [date, setDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, notify] = useState<'error' | 'stalePreview' | 'cleared' | 'nothing'>()
  const [plan, confirm] = useState<{ ticket: string; boundary: string; sum: Totals }>()
  const today = new Date()
  const boundary = period === 'custom' ? date : period === 'all' ? '' : dayKey(offsetDay(today, -Number(period)))
  const before = period === 'all' ? 'all' : new Date(boundary+'T00:00:00').getTime()
  const valid = before === 'all' || (Number.isFinite(before) && boundary <= dayKey(today) && dayKey(new Date(before)) === boundary)
  async function run(ticket?: string) {
    if (busy || disabled) return
    setBusy(true)
    notify(undefined)
    try {
      const reply = await request(ticket ? {action:'clear', ticket} : {action:'previewClear', before, cursor})
      if (reply.status === 409) { confirm(undefined); notify('stalePreview'); return }
      if (!reply.ok) throw new Error('Usage cleanup failed.')
      if (ticket) {
        confirm(undefined)
        notify('cleared')
        await reload()
        return
      }
      const data = await reply.json()
      const sum = result.rows.filter(row => row.time < data.before).reduce(add, empty())
      if (sum.requests !== data.requests || sum.total !== data.tokens) { notify('stalePreview'); return }
      if (!data.ticket) { notify('nothing'); return }
      confirm({ticket:data.ticket, boundary, sum})
    } catch { confirm(undefined); notify('error') }
    finally { setBusy(false) }
  }
  return <section className="ou-box ou-inset ou-management">
    <strong>{t('clearTitle')}</strong>
    <p>{t('keep')}</p>
    <div className="ou-line">
      <label>{t('period')}<select value={period} disabled={busy} onChange={e=>{ setPeriod(e.target.value); notify(undefined) }}>
        {[30,90,180,365].map(n=><option key={n} value={n}>{n} {t('days')}</option>)}
        <option value="custom">{t('custom')}</option><option value="all">{t('clearAll')}</option>
      </select></label>
      {period !== 'all' && <label>{t('before')}{period === 'custom'
        ? <input type="date" required value={date} disabled={busy} max={dayKey(today)} onChange={e=>{setDate(e.target.value); notify(undefined)}}/>
        : <b>{boundary}</b>}</label>}
      <button className="ou-btn ou-push" disabled={disabled || busy || !valid} onClick={()=>run()}>{t('preview')}</button>
    </div>
    <p>{t('clearHelp')}</p>
    {notice && <p role="status">{t(notice)}</p>}
    {plan && <Dialog title={t('clearTitle')} close={()=>{ if (!busy) confirm(undefined) }}>
      <strong>{plan.boundary ? t('before')+' · '+plan.boundary : t('clearAll')}</strong>
      <dl>
        <dt>{t('requests')}</dt><dd>{plan.sum.requests.toLocaleString()}</dd>
        <dt>{t('tokens')}</dt><dd>{plan.sum.total.toLocaleString()}</dd>
        <dt>{t('cost')}</dt><dd>{cost(plan.sum,invalid ? NaN : undefined)}
          {!!plan.sum.unknown && ' · '+plan.sum.unknown+' '+t('unpriced')}</dd>
      </dl>
      <p>{t('clearHelp')}</p><strong>{t('clearWarning')}</strong>
      <footer><button className="ou-btn" disabled={busy} onClick={()=>confirm(undefined)}>{t('cancel')}</button>
        <button className="ou-btn ou-danger" disabled={busy || disabled} onClick={()=>run(plan.ticket)}>{t('clearConfirm')}</button></footer>
    </Dialog>}
  </section>
}

export type BotLink = { subscribe(fn: () => void): () => void; get(): { bots:boolean; memory:boolean } }
export function UsagePage({ t, bots }: Text & { bots: BotLink }) {
  const {bots:showBots, memory:showMemory} = useSyncExternalStore(bots.subscribe, bots.get)
  const [exchange, setExchange] = useState(String(defaultExchange))
  const [tab, show] = useState<typeof tabs[number]>('overview')
  const [data, set] = useState<Pricing>()
  const [blocks, replace] = useState<Blocks>()
  const [failed, partial] = useState(0)
  const known = useRef<{ cursor?: string; priceVersion?: string }>({})
  const [directory, update] = useState<AccountDirectory>()
  const [busy, working] = useState(false)
  const [error, fail] = useState<'error' | 'conflict'>()
  const flight = useRef(false)
  const load = useCallback(async (action = 'list', extra = {}): Promise<'ok' | 'conflict' | 'error'> => {
    if (flight.current) return 'error'
    flight.current = true
    working(true)
    try {
      const saving = action === 'save'
      const [response, info] = await Promise.all([request({ action, paged: true, ...known.current, ...extra }), saving ? undefined : accounts().catch(()=>undefined)])
      if (response.status === 409) { fail('conflict'); return 'conflict' }
      if (!response.ok) throw new Error('Usage unavailable.')
      const reply: { priceVersion: string } & (Pricing | HistoryReply | UsagePageData | (HistoryReply & Pricing) | (UsagePageData & Pricing)) = await response.json()
      if ('cursor' in reply) {
        if ('chunks' in reply) {
          const apply = await receivePages(reply, async next => {
            const page = await request({ action: 'page', cursor: known.current.cursor, snapshot: reply.cursor, next })
            if (!page.ok) throw new Error('Usage page unavailable.')
            return page.json()
          })
          replace(apply)
        } else if ('records' in reply) replace(prev => mergeHistory(prev, reply))
        known.current.cursor = reply.cursor
        partial(reply.failed)
        update(prev => directoryKey(prev) === directoryKey(info) ? prev : info)
      }
      if ('prices' in reply) {
        const { prices, media, version, updated, choices, revision, invalidMatches, stale } = reply
        set({ prices, media, version, updated, choices, revision, invalidMatches, stale })
        known.current.priceVersion = reply.priceVersion
      }
      fail(undefined)
      return 'ok'
    } catch { fail('error'); return 'error' }
    finally { flight.current=false; working(false) }
  },[])
  useEffect(()=>{ void load() },[load])
  useEffect(()=>{
    const timer = setInterval(()=>{ if (!document.hidden && tab==='overview') void load() },30000)
    return ()=>clearInterval(timer)
  },[load,tab])
  const rate = useMemo(()=>data && createRater(data,directory,Number(exchange)),[data,directory,exchange])
  const result = useMemo(()=>rate && blocks && rate(blocks.values()),[rate,blocks])
  return <section data-ov-usage-page="" className="ou-page">
    <style>{styles}</style>
    <SettingsTabs label={t('title')} actions={<button disabled={busy} onClick={()=>load()}>↻ {t('refresh')}</button>}>
      {tabs.map(id=><button type="button" key={id} data-view={id} className="vk-dir-row" aria-current={tab===id?'page':undefined}
        onClick={()=>show(id)}>{t(id)}</button>)}
    </SettingsTabs>
    {error && <p role="alert">{t(error)}</p>}
    {!data && busy && <ReadingUsage t={t} />}
    {data && result && <>
      {!directory && <p role="status">{t('unlinked')}</p>}
      {data.stale && <p role="status">{t('stale')}</p>}
      {!!failed && <p role="status">{failed} {t('partial')} · {t('savedHistory')}</p>}
      {data.invalidMatches && <p role="alert">{t('invalidMatches')}</p>}
      <Overview showBots={showBots} showMemory={showMemory} exchange={exchange} setExchange={setExchange} active={tab==='overview'} invalidMatches={data.invalidMatches} result={result} t={t} match={()=>show('mapping')}/>
      {tab==='mapping' && !data.invalidMatches && <Matching data={data} routes={result.routes} t={t} save={(key,choice,revision)=>load('save',{key,choice,revision})}/>}
      {tab==='manage' && <DataManagement t={t} result={result} disabled={busy || !!failed || !!error}
        cursor={known.current.cursor} invalid={data.invalidMatches} reload={load}/>}
      {tab==='prices' && <PriceList data={data} t={t} busy={busy} sync={()=>load('refresh')}/>}
    </>}
  </section>
}
