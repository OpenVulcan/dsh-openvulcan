import { useEffect, useRef, useState } from 'react'
import { SettingsTabs } from '../settings/tabs.tsx'
import { Pages } from '../usage/components.tsx'
import base from '../usage/usage.css'
import styles from './page.css'
import { analysisPath, batchLimit, categories, diskTotals, type Issue, type Listing, type Progress, type Breakdown, type Outcome, type Reply, type SessionRow } from './contracts.ts'
import type { OptimizationText } from './locales.ts'

export interface OptimizationProps { t: OptimizationText }
type Run = { controller: AbortController; ticket?: string }
type Active = Progress & { total: number }
const pageSize = 30

async function request<T>(action: 'list'|'start'|'poll'|'cancel', key?: string | string[], signal?: AbortSignal): Promise<T> {
  const response = await fetch(analysisPath, {
    method: 'POST', signal, keepalive:action==='cancel', headers: { 'X-OpenVulcan':'1', 'Content-Type':'application/json' },
    body: JSON.stringify({ action, key }), cache: 'no-store', redirect: 'error',
  })
  if (!response.ok) throw new Error('Storage analysis unavailable.')
  return response.json()
}

function stop(run?: Run) {
  if (!run) return
  run.controller.abort()
  if (run.ticket) {
    void request('cancel',run.ticket).catch(() => {})
    run.ticket = undefined
  }
}

function size(bytes?: number) {
  if (bytes == null) return '—'
  if (bytes < 1024) return bytes + ' B'
  const unit = Math.min(4, Math.floor(Math.log(bytes)/Math.log(1024)))
  return (bytes / 1024 ** unit).toFixed(2) + ' ' + ['B','KiB','MiB','GiB','TiB'][unit]
}

function percent(n: number) {
  if (n === 0) return '0%'
  return n < 0.001 ? '<0.1%' : (100*n).toFixed(1) + '%'
}

function Distribution({ data, t }: { data: Breakdown; t: OptimizationText }) {
  const [expanded,setExpanded] = useState(false)
  const ranked = [...categories].sort((a,b) => data.counts[b]-data.counts[a])
  const largest = ranked[0]!
  return <>
    <button type="button" className="osa-toggle" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
      <span className="osa-bar" aria-hidden="true">
        {categories.map(k => <i key={k} data-kind={k} style={{width:(100*data.counts[k]/data.logical)+'%'}}/>)}
      </span>
      <span className="osa-legend">
        <i data-kind={largest}/>{t(largest)} <b>{percent(data.counts[largest]/data.logical)}</b>
        <span className="ou-push">{t(expanded?'collapse':'expand')} {expanded?'⌃':'⌄'}</span>
      </span>
    </button>
    {expanded && <div className="osa-detail">
      <div className="osa-facts">
        {t('logical')} <b title={data.logical+' B'}>{size(data.logical)}</b>
        {t('events')} <b>{data.events.toLocaleString()}</b>
      </div>
      {ranked.map(k => <div key={k} data-category={k}>
        <i data-kind={k}/><span>{t(k)}</span><span title={data.counts[k]+' B'}>{size(data.counts[k])}</span>
        <b>{percent(data.counts[k]/data.logical)}</b>
      </div>)}
    </div>}
  </>
}

export function OptimizationPage({ t }: OptimizationProps) {
  const [rows,setRows] = useState<SessionRow[]>([])
  const [loading,setLoading] = useState(true)
  const [failed,setFailed] = useState<Issue>()
  const [search,setSearch] = useState('')
  const [filter,setFilter] = useState('any')
  const [order,setOrder] = useState('largest')
  const [page,setPage] = useState(0)
  const [active,setActive] = useState<Active>()
  const run = useRef<Run | undefined>(undefined)
  // Keep only summary counters for the current revision in this mounted page.
  // 只在当前页面保留对应版本的统计结果，不落盘。
  const cache = useRef(new Map<string,Outcome>())
  const listing = useRef<AbortController | undefined>(undefined)
  const [skippedProjects,setSkippedProjects] = useState(0)
  async function refresh() {
    listing.current?.abort()
    const controller = new AbortController()
    listing.current = controller
    setLoading(true)
    setFailed(undefined)
    try {
      const data = await request<Listing | {issue:Issue}>('list',undefined,controller.signal)
      if (controller.signal.aborted) return
      if ('issue' in data) { setFailed(data.issue); return }
      const keys = new Set(data.rows.map(row => row.key))
      // Retry only replaces results for its own selection. Unrelated errors
      // stay visible until their file revision changes or their scan succeeds.
      // 筛选重试只替换选中项的结果。其他错误保留到日志变化或再次分析成功。
      for (const key of cache.current.keys()) if (!keys.has(key)) cache.current.delete(key)
      setSkippedProjects(data.skippedProjects)
      setRows(data.rows)
      setPage(0)
      return data.rows
    } catch {
      if (!controller.signal.aborted) setFailed('failed')
    } finally {
      if (listing.current === controller) {
        listing.current = undefined
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    void refresh()
    const leave = () => {
      listing.current?.abort()
      stop(run.current)
    }
    window.addEventListener('pagehide',leave)
    return () => {
      window.removeEventListener('pagehide',leave)
      leave()
      listing.current = undefined
      run.current = undefined
    }
  },[])

  async function scan(queue: SessionRow[]) {
    if (run.current || loading) return
    const current: Run = { controller:new AbortController() }
    const {signal} = current.controller
    run.current = current
    setFailed(undefined)
    try {
      for (let offset=0; offset<queue.length && !signal.aborted; offset+=batchLimit) {
        const keys = queue.slice(offset,offset+batchLimit).map(row=>row.key)
        const total = queue.length
        setActive({key:keys[0]!,index:offset+1,total,bytes:0,logical:0})
        const initial = await request<{ticket:string} | {issue:Issue}>('start',keys,signal)
        if ('issue' in initial) {
          if (!signal.aborted) setFailed(initial.issue)
          break
        }
        current.ticket = initial.ticket
        if (signal.aborted) { stop(current); break }
        while (!signal.aborted) {
          const reply = await request<Reply>('poll',initial.ticket,signal)
          if (signal.aborted) break
          if ('issue' in reply) { setFailed(reply.issue); stop(current); break }
          for (const {key,outcome} of reply.updates) cache.current.set(key,outcome)
          if (reply.done) { current.ticket = undefined; break }
          if (reply.progress) setActive({...reply.progress,index:offset+reply.progress.index,total})
        }
      }
    } catch {
      if (!signal.aborted) setFailed('failed')
      stop(current)
    } finally {
      if (run.current === current) {
        run.current = undefined
        setActive(undefined)
      }
    }
  }

  const result = (row:SessionRow) => {
    const entry = cache.current.get(row.key)
    return entry && 'result' in entry ? entry.result : undefined
  }
  const title = (row:SessionRow) => result(row)?.title || row.title || row.id
  const query = search.trim().toLowerCase()
  const matched = rows.filter(row => (filter==='any' || (filter==='archived')===row.archived) &&
    (!query || [title(row),row.project,row.id].some(value => value?.toLowerCase().includes(query))))
  if (order === 'newest') matched.sort((a,b) => b.created-a.created)
  const pending = matched.filter(row => !row.unavailable && !result(row))
  const errors = matched.filter(row=>{
    const entry = cache.current.get(row.key)
    const issue = row.unavailable ?? (entry && 'issue' in entry ? entry.issue : undefined)
    return issue==='failed' || issue==='invalid' || issue==='changed'
  })
  const skipped = matched.filter(row=>row.unavailable==='migration' || row.unavailable==='unsupported' ||
    row.unavailable==='unwritten' || row.unavailable==='encoding').length
  async function retry() {
    const ids = new Set(errors.map(row=>row.id))
    const latest = await refresh()
    if (latest) await scan(latest.filter(row=>ids.has(row.id) && !row.unavailable))
  }
  const count = Math.ceil(matched.length/pageSize)
  const index = Math.min(page,Math.max(0,count-1))
  const busy = !!active || loading
  const disk = diskTotals(matched,skippedProjects)
  return <section className="ou-page" data-ov-optimization-page="" aria-busy={busy}>
    <style>{base}{styles}</style>
    <SettingsTabs label={t('title')} actions={<button disabled={busy} onClick={refresh}>↻ {t('refresh')}</button>}>
      <button className="vk-dir-row" aria-current="page">{t('storage')}</button>
    </SettingsTabs>
    <p>{t('note')}</p>
    {loading && <div role="status" className="ou-line">{t('waiting')}
      <button className="ou-btn" onClick={()=>listing.current?.abort()}>{t('cancel')}</button>
    </div>}
    {!loading && skippedProjects>0 && <p role="status">{t('skippedProjects')} {skippedProjects}</p>}
    {failed && <p role="alert">{t(failed)}</p>}
    <div className="ou-box osa-summary">
      <div>{t('sessions')}<strong>{matched.length.toLocaleString()}</strong></div>
      <div>{t('disk')}
        <strong title={disk.total==null?undefined:disk.total+' B'}>{size(disk.total)}</strong>
        {disk.history>0 && <small>{t('currentLog')} {size(disk.current)} · {t('history')} {size(disk.history)}</small>}
        {disk.incomplete && <small>{t('partial')}</small>}
      </div>
      <div>{t('analyzed')}<strong>{matched.filter(result).length.toLocaleString()}</strong></div>
    </div>
    <section className="ou-box">
      <div className="ou-line ou-inset">
        <input type="search" aria-label={t('search')} placeholder={t('search')} value={search}
          onChange={e=>{ setSearch(e.target.value); setPage(0) }}/>
        <select aria-label={t('filter')} value={filter} onChange={e=>{ setFilter(e.target.value); setPage(0) }}>
          {(['any','current','archived'] as const).map(k=><option key={k} value={k}>{t(k)}</option>)}
        </select>
        <select aria-label={t('order')} value={order} onChange={e=>{ setOrder(e.target.value); setPage(0) }}>
          {(['largest','newest'] as const).map(k=><option key={k} value={k}>{t(k)}</option>)}
        </select>
        {active ? <div className="ou-line ou-push">
          <span role="status">{t('scanning')} {active.index} / {active.total}</span>
          <button className="ou-btn" onClick={()=>stop(run.current)}>{t('cancel')}</button>
        </div> : <button className="ou-btn ou-push osa-start" disabled={loading || !pending.length}
          onClick={()=>scan(pending)}>{t('all')} ({pending.length})</button>}
      </div>
      <div className="ou-line ou-inset osa-meta">
        <small>{t('stale')}</small>
        {!!skipped && <small>{t('skipped')} {skipped}</small>}
        {!!errors.length && <button className="ou-btn osa-retry" disabled={busy} onClick={retry}>
          {t('retry')} ({errors.length})
        </button>}
        <Pages index={index} count={count} change={setPage} t={t}/>
      </div>
      {matched.length>0 && <div className="osa-row osa-head">
        <span>{t('detail')} / {t('project')}</span><span>{t('size')}</span><span>{t('breakdown')}</span>
      </div>}
      {matched.slice(index*pageSize,(index+1)*pageSize).map(row=>{
        const entry = cache.current.get(row.key)
        const running = row.key === active?.key
        return <article className="osa-row" data-session-id={row.id} key={row.key}>
          <div className="osa-session">
            <strong title={title(row)+' · '+row.id}>{title(row)}</strong>
            <small title={row.project}>{[row.archived && t('archived'),row.project,row.created>0 && new Date(row.created).toLocaleDateString()].filter(Boolean).join(' · ')}</small>
          </div>
          <div className="osa-size">
            <b title={row.disk == null ? undefined : row.disk+' B'}>{size(row.disk)}</b>
            {row.partialDisk && <small>{t('partial')}</small>}
            {row.currentDisk!=null && row.currentDisk!==row.disk && <>
              <small>{t('currentLog')} {size(row.currentDisk)}</small>
              <small>{t('history')} {size(row.disk==null?undefined:row.disk-row.currentDisk)}</small>
            </>}
          </div>
          {running ? <div className="osa-progress">
            <progress aria-label={t('scanning')} value={active.bytes===row.currentDisk?undefined:active.bytes} max={row.currentDisk || 1}/>
            <small>{active.bytes===row.currentDisk
              ? t('processed')+' · '+size(active.logical)
              : t('scanning')+' · '+size(active.bytes)+' / '+size(row.currentDisk)}</small>
          </div> : entry && 'result' in entry ? <Distribution data={entry.result} t={t}/> :
            <small>{t(row.unavailable ?? (entry && 'issue' in entry?entry.issue:'remaining'))}</small>}
          <button className="ou-btn" disabled={busy || !!row.unavailable} onClick={()=>scan([row])}>
            {t(entry && 'result' in entry?'rescan':'analyze')}
          </button>
        </article>
      })}
      {!loading && !failed && !matched.length && <div className="ou-empty">{t('empty')}</div>}
    </section>
  </section>
}
