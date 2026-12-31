import { useEffect, useRef, useState } from 'react'
import { SettingsTabs } from '../settings/tabs.tsx'
import { Dialog, Pages } from '../usage/components.tsx'
import base from '../usage/usage.css'
import styles from './page.css'
import { analysisPath, batchLimit, categories, diskTotals, type Issue, type Listing, type Progress, type Breakdown, type Outcome, type Removal, type Reply, type SessionRow } from './contracts.ts'
import type { OptimizationText } from './locales.ts'
import type { EditAction, EditReply, Savings } from './contracts.ts'

export interface OptimizationProps {
  t: OptimizationText
  sessions: {
    refresh(): Promise<void>
    retainInfo(id: string): { getSnapshot(): { referenceCount: number } }
  }
}
type Report = { removed: number; skipped: number; issue?: Issue|'uncertain'|'refreshFailed' }
type Run = { controller: AbortController; ticket?: string }
type Active = Progress & { total: number }
const pageSize = 30

// DSH persists composer drafts on the client, outside the JSONL log. Check
// the current profile without transmitting draft text or opening a session.
// DSH 草稿存在客户端，日志里看不到。只在当前客户端判断，不传送草稿或打开会话。
function locallyUnused(sessions: OptimizationProps['sessions'], id: string) {
  try {
    if (sessions.retainInfo(id).getSnapshot().referenceCount!==0) return false
    const raw = localStorage.getItem('dsh.conversation.'+id)
    if (raw===null) return true
    const {draft} = JSON.parse(raw)
    if (typeof draft==='string') return draft===''
    return draft?.text==='' && Array.isArray(draft.references) && !draft.references.length &&
      (!draft.quotes || (Array.isArray(draft.quotes) && !draft.quotes.length)) && !draft.command &&
      Object.keys(draft).every(k=>['text','references','quotes'].includes(k))
  } catch { return false }
}

async function request<T>(action: EditAction|'list'|'start'|'poll'|'cancel'|'removeEmpty', key?: string | string[], signal?: AbortSignal): Promise<T> {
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

type Editor = {row:SessionRow;action:EditAction;working?:boolean;preview?:Savings;ticket?:string;message?:Parameters<OptimizationText>[0]}

export function OptimizationPage({ t, sessions }: OptimizationProps) {
  const [history,setHistory] = useState(false)
  const [editor,setEditor] = useState<Editor>()
  const [rows,setRows] = useState<SessionRow[]>([])
  const [loading,setLoading] = useState(true)
  const [failed,setFailed] = useState<Issue>()
  const [search,setSearch] = useState('')
  const [filter,setFilter] = useState('any')
  const [order,setOrder] = useState('largest')
  const [page,setPage] = useState(0)
  const [active,setActive] = useState<Active>()
  const [preview,setPreview] = useState<SessionRow[]>()
  const [removing,setRemoving] = useState(false)
  const [report,setReport] = useState<Report>()
  const run = useRef<Run | undefined>(undefined)
  // Keep only summary counters for the current revision in this mounted page.
  // 只在当前页面保留对应版本的统计结果，不落盘。
  const cache = useRef(new Map<string,Outcome>())
  const listing = useRef<AbortController | undefined>(undefined)
  const [skippedProjects,setSkippedProjects] = useState(0)
  const [cleanupIssue,setCleanupIssue] = useState<Listing['cleanupIssue']>()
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
      setCleanupIssue(data.cleanupIssue)
      for (const row of data.rows) if (row.removable && !locallyUnused(sessions,row.id)) row.removable = false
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

  async function remove() {
    if (!preview || run.current || loading) return
    const current = {controller:new AbortController()}
    const {signal} = current.controller
    run.current = current
    setRemoving(true)
    const summary: Report = {removed:0,skipped:0}
    try {
      for (let i=0; i<preview.length && !signal.aborted; i+=batchLimit) {
        const batch = preview.slice(i,i+batchLimit)
        const keys = batch.filter(row=>locallyUnused(sessions,row.id)).map(row=>row.key)
        summary.skipped += batch.length-keys.length
        if (!keys.length) continue
        const reply = await request<Removal | {issue:Issue}>('removeEmpty',keys,signal)
        if ('issue' in reply) { summary.issue = reply.issue; break }
        summary.removed += reply.removed.length
        summary.skipped += keys.length-reply.removed.length
        const deleted = new Set(reply.removed)
        setRows(rows=>rows.filter(row=>!deleted.has(row.key)))
      }
    } catch { summary.issue = 'uncertain' }
    if (signal.aborted) return
    const [updated,sidebar] = await Promise.allSettled([refresh(),sessions.refresh()])
    if (signal.aborted) return
    if (sidebar.status==='rejected' || updated.status==='rejected' || !updated.value)
      summary.issue ??= 'refreshFailed'
    run.current = undefined
    setRemoving(false)
    setPreview(undefined)
    setReport(summary)
  }

  async function edit(state:Editor) {
    if (run.current || loading) return
    const {row,action}=state
    if (action!=='previewSlim' && (row.locked || !locallyUnused(sessions,row.id))) {
      setEditor({...state,message:'protectedLog'})
      return
    }
    const current:Run={controller:new AbortController()}
    const {signal}=current.controller
    run.current=current
    setEditor({...state,working:true})
    try {
      const answer=await request<EditReply>(action,state.ticket ?? row.key,signal)
      if (signal.aborted) return
      if ('issue' in answer) setEditor({row,action,message:answer.issue})
      else if ('preview' in answer) setEditor({row,action:'applySlim',...answer})
      else {
        const ok=await refresh()
        if (!signal.aborted) setEditor({row,action,message:!ok?'refreshFailed':
          action==='applySlim'?'slimDone':action==='restoreSlim'?'restored':'forgotten'})
      }
    } catch {
      if (!signal.aborted) setEditor({row,action,message:'writeFailed'})
    } finally {
      if (run.current===current) run.current=undefined
    }
  }
  const result = (row:SessionRow) => {
    const entry = cache.current.get(row.key)
    return entry && 'result' in entry ? entry.result : undefined
  }
  const title = (row:SessionRow) => row.blank ? t('newSession') : result(row)?.title || row.title || row.id
  const query = search.trim().toLowerCase()
  const removable = (row:SessionRow) => {
    const entry = cache.current.get(row.key)
    return row.removable && !(entry && 'issue' in entry)
  }
  const matched = rows.filter(row => {
    if (history && (row.blank || (filter==='backedUp' && row.backup==null))) return false
    if (filter==='emptyOnly' && !row.blank || filter==='detachedOnly' && !row.detached ||
        filter==='archived' && !row.archived || filter==='current' && row.archived) return false
    return !query || [title(row),row.project,row.id,row.blank ? t('noMessages') : '',row.detached ? t('detached') : '']
      .some(value => value?.toLowerCase().includes(query))
  })
  if (order === 'newest') matched.sort((a,b) => b.created-a.created)
  const pending = matched.filter(row => !row.unavailable && !result(row))
  const empty = matched.filter(removable)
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
  const busy = !!active || loading || removing || !!editor
  function tab(value:boolean) {setHistory(value);setPage(0);setFilter('any')}
  function dismissEditor() {
    if (editor?.working) {
      if (editor.action!=='previewSlim') return
      stop(run.current)
    }
    setEditor(undefined)
  }
  const singleDetached = preview?.length===1 && preview[0]?.detached
  const editProtected=!!editor && (editor.row.locked || !locallyUnused(sessions,editor.row.id))
  const disk = diskTotals(matched,skippedProjects)
  return <section className="ou-page" data-ov-optimization-page="" aria-busy={busy}>
    <style>{base}{styles}</style>
    <SettingsTabs label={t('title')} actions={<button disabled={busy} onClick={refresh}>↻ {t('refresh')}</button>}>
      <button className="vk-dir-row" disabled={busy} aria-current={!history?'page':undefined} onClick={()=>tab(false)}>{t('storage')}</button>
      <button className="vk-dir-row osa-history" disabled={busy} aria-current={history?'page':undefined} onClick={()=>tab(true)}>{t('slim')}</button>
    </SettingsTabs>
    <p>{t(history?'slimNote':'note')}</p>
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
      {history ? <div>{t('backups')}<strong>{size(matched.reduce((n,row)=>n+(row.backup??0),0))}</strong></div> :
        <div>{t('analyzed')}<strong>{matched.filter(result).length.toLocaleString()}</strong></div>}
    </div>
    <section className="ou-box">
      <div className="ou-line ou-inset">
        <input type="search" aria-label={t('search')} placeholder={t('search')} value={search}
          onChange={e=>{ setSearch(e.target.value); setPage(0) }}/>
        <select aria-label={t('filter')} value={filter} onChange={e=>{ setFilter(e.target.value); setPage(0) }}>
          {(history ? ['any','current','archived','backedUp'] as const :
            ['any','current','archived','emptyOnly','detachedOnly'] as const).map(k=><option key={k} value={k}>{t(k)}</option>)}
        </select>
        <select aria-label={t('order')} value={order} onChange={e=>{ setOrder(e.target.value); setPage(0) }}>
          {(['largest','newest'] as const).map(k=><option key={k} value={k}>{t(k)}</option>)}
        </select>
        {!history && <><button className="ou-btn ou-push osa-cleanup" disabled={busy || !empty.length}
          onClick={()=>setPreview(empty)}>{t('cleanup')} ({empty.length})</button>
        {active ? <div className="ou-line">
          <span role="status">{t('scanning')} {active.index} / {active.total}</span>
          <button className="ou-btn" onClick={()=>stop(run.current)}>{t('cancel')}</button>
        </div> : <button className="ou-btn osa-start" disabled={busy || !pending.length}
          onClick={()=>scan(pending)}>{t('all')} ({pending.length})</button>}</>}
      </div>
      <div className="ou-line ou-inset osa-meta">
        <small>{t('stale')}</small>
        {!history && cleanupIssue && <small>{t(cleanupIssue)}</small>}
        {!!skipped && <small>{t('skipped')} {skipped}</small>}
        {!history && !!errors.length && <button className="ou-btn osa-retry" disabled={busy} onClick={retry}>
          {t('retry')} ({errors.length})
        </button>}
        <Pages index={index} count={count} change={setPage} t={t}/>
      </div>
      {matched.length>0 && <div className="osa-row osa-head">
        <span>{t('detail')} / {t('project')}</span><span>{t('size')}</span><span>{t(history?'slim':'breakdown')}</span><span>{t('actions')}</span>
      </div>}
      {matched.slice(index*pageSize,(index+1)*pageSize).map(row=>{
        const entry = cache.current.get(row.key)
        const running = row.key === active?.key
        const protectedLog=row.locked || (history && !locallyUnused(sessions,row.id))
        return <article className="osa-row" data-session-id={row.id} key={row.key}>
          <div className="osa-session">
            <strong title={title(row)+' · '+row.id}>{title(row)}
              {row.blank && <span className="osa-empty">{t('noMessages')}</span>}
              {row.detached && <span className="osa-empty osa-detached">{t('detached')}</span>}
            </strong>
            <small title={row.blank ? row.id : row.project}>{[row.archived && t('archived'),row.project,
              row.created>0 && (row.blank ? new Date(row.created).toLocaleString() : new Date(row.created).toLocaleDateString()),
              row.blank && row.id].filter(Boolean).join(' · ')}</small>
          </div>
          <div className="osa-size">
            <b title={row.disk == null ? undefined : row.disk+' B'}>{size(row.disk)}</b>
            {row.partialDisk && <small>{t('partial')}</small>}
            {row.currentDisk!=null && row.currentDisk!==row.disk && <>
              <small>{t('currentLog')} {size(row.currentDisk)}</small>
              <small>{t('history')} {size(row.disk==null?undefined:row.disk-row.currentDisk)}</small>
            </>}
          </div>
          {history ? <small>{row.backup!=null && <b>{t('backups')} · {size(row.backup)}　</b>}
            {row.unavailable ? t(row.unavailable) : protectedLog ? t('protectedLog') : row.backup==null && t('slimReady')}</small> :
          running ? <div className="osa-progress">
            <progress aria-label={t('scanning')} value={active.bytes===row.currentDisk?undefined:active.bytes} max={row.currentDisk || 1}/>
            <small>{active.bytes===row.currentDisk
              ? t('processed')+' · '+size(active.logical)
              : t('scanning')+' · '+size(active.bytes)+' / '+size(row.currentDisk)}</small>
          </div> : entry && 'result' in entry ? <Distribution data={entry.result} t={t}/> :
            <small>{t(row.unavailable ?? (entry && 'issue' in entry ? entry.issue : row.blank ? 'initialOnly' : 'remaining'))}</small>}
          <div className="osa-actions">
            {!row.unavailable && !row.blank && row.backup==null &&
              <button className="ou-btn osa-slim" disabled={busy} onClick={()=>edit({row,action:'previewSlim'})}>
                {t(history?'previewSlim':'slimOne')}
              </button>}
            {row.backup!=null && !row.unavailable &&
              <button className="ou-btn osa-restore" disabled={busy || protectedLog}
                onClick={()=>setEditor({row,action:'restoreSlim'})}>{t('restoreSlim')}</button>}
            {history && row.backup!=null && !row.unavailable &&
              <button className="ou-btn ou-danger osa-forget" disabled={busy || protectedLog}
                onClick={()=>setEditor({row,action:'forgetSlim'})}>{t('forgetSlim')}</button>}
            {row.blank && !removable(row) && <small>{t('protected')}</small>}
            {!history && <button className="ou-btn osa-analyze" disabled={busy || !!row.unavailable} onClick={()=>scan([row])}>
              {t(entry && 'result' in entry?'rescan':'analyze')}
            </button>}
            {row.detached && removable(row) && <button className="ou-btn ou-danger osa-remove" disabled={busy}
              onClick={()=>setPreview([row])}>{t('removeOne')}</button>}
          </div>
        </article>
      })}
      {!loading && !failed && !matched.length && <div className="ou-empty">{t('empty')}</div>}
    </section>
    {editor && <Dialog title={t(editor.action==='applySlim'?'slim':editor.action)} close={dismissEditor}>
      <strong>{title(editor.row)}</strong>
      {title(editor.row)!==editor.row.id && <small>{editor.row.id}</small>}
      {editor.working ? <div role="status">{t(editor.action==='previewSlim'?'preparing':'editing')}
        <progress className="osa-working"/></div> : editor.message ? <p role="status">{t(editor.message)}</p> :
        editor.preview ? <>
          <div className="osa-estimate">
            <div>{t('beforeSlim')}<b>{size(editor.preview.before)}</b></div>
            <div>{t('afterSlim')}<b>{size(editor.preview.after)}</b></div>
            <div>{t('reduction')}<b>{size(editor.preview.before-editor.preview.after)}</b></div>
            <div>{t('reducedBody')}<b>{size(editor.preview.logicalSaved)}</b></div>
            <div>{t('changedCalls')}<b>{editor.preview.calls}</b></div>
            <div>{t('changedResults')}<b>{editor.preview.results}</b></div>
          </div>
          <small>{t('checkpoint')} #{editor.preview.checkpoint}</small>
          <p>{t('slimWarning')}</p>
        </> : <p>{t(editor.action==='restoreSlim'?'confirmRestore':'confirmForget')}</p>}
      {editProtected && !editor.working && !editor.message && <p role="status">{t('protectedLog')}</p>}
      <footer>
        {editor.message ? <button className="ou-btn ou-primary" onClick={dismissEditor}>{t('ok')}</button> : <>
          <button className="ou-btn" disabled={editor.working && editor.action!=='previewSlim'} onClick={dismissEditor}>{t('back')}</button>
          {!editor.working && <button className={'ou-btn osa-confirm '+(editor.action==='forgetSlim'?'ou-danger':'ou-primary')}
            disabled={editProtected} onClick={()=>edit(editor)}>{t(editor.action)}</button>}
        </>}
      </footer>
    </Dialog>}
    {preview && <Dialog title={t('cleanup')+' ('+preview.length+')'} close={()=>{if (!removing) setPreview(undefined)}}>
      <strong>{t(singleDetached?'detachedConfirm':'confirm')}</strong>
      <div>{t(singleDetached?'detachedScope':'scope')}</div>
      <ul className="osa-preview">{preview.map(row=><li key={row.key}>
        <b>{[row.archived && t('archived'),row.detached ? t('detached') : row.project,new Date(row.created).toLocaleString()].filter(Boolean).join(' · ')}</b>
        <small>{row.id} · {size(row.disk)}</small>
      </li>)}</ul>
      <footer>
        <button className="ou-btn" disabled={removing} onClick={()=>setPreview(undefined)}>{t('back')}</button>
        <button className="ou-btn ou-danger" disabled={removing} onClick={remove}>{t(removing?'removing':'remove')}</button>
      </footer>
    </Dialog>}
    {report && <Dialog title={t('cleanupResult')} close={()=>setReport(undefined)}>
      <strong data-removed={report.removed}>{t('removed')} · {report.removed}</strong>
      {!!report.skipped && <div data-skipped={report.skipped}>{t('skipped')} · {report.skipped}　{t('kept')}</div>}
      {report.issue && <div role="alert">{t(report.issue)}</div>}
      <footer><button className="ou-btn ou-primary" onClick={()=>setReport(undefined)}>{t('ok')}</button></footer>
    </Dialog>}
  </section>
}
