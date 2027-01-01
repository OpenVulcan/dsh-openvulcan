import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { SettingsTabs } from '../settings/tabs.tsx'
import { Dialog, Pages, local } from '../usage/components.tsx'
import styles from '../usage/usage.css'
import { archivePath, type ArchivedRow, type ArchiveList, type BatchResult, type DeletionPreview, type Issue } from './contracts.ts'
import type { ArchiveText } from './locales.ts'

const size = 30
type Action = 'list' | 'preview' | 'restore' | 'delete'
type DeletionResult = { count?: number; remaining?: ArchivedRow[]; issue?: Issue; refreshFailed?: boolean }
export interface ArchiveHost {
  sessions: { refresh(): Promise<void>; list: {
    getSnapshot(): { byId: Record<string,{title?: string}> }
    subscribe(callback: () => void): () => void
  } }
}
export interface ArchiveProps { t: ArchiveText; sessions: ArchiveHost['sessions'] }

class Rejected extends Error {
  constructor(readonly issue: Issue) { super(issue) }
}
async function post<T>(body: object): Promise<T> {
  const response = await fetch(archivePath, {method:'POST', headers:{'X-OpenVulcan':'1','Content-Type':'application/json'},
    body:JSON.stringify(body), cache:'no-store', redirect:'error'})
  const data = await response.json()
  if (!response.ok) throw new Rejected(data.issue || 'failed')
  return data
}

export function ArchivePage({ t, sessions }: ArchiveProps) {
  const { list } = sessions
  const {byId} = useSyncExternalStore(list.subscribe,list.getSnapshot)
  const [data, set] = useState<ArchiveList>()
  const [project, filter] = useState('')
  const [query, search] = useState('')
  const [page, change] = useState(0)
  const [chosen, select] = useState(new Set<string>())
  const [pending, working] = useState<Action>()
  const busy = !!pending
  const [issue, fail] = useState<Issue>()
  const [restored, notice] = useState<number>()
  const [result, report] = useState<DeletionResult>()
  const [plan, confirm] = useState<DeletionPreview & { rows: ArchivedRow[] }>()
  const flight = useRef(false)
  const rows = data?.rows ?? []
  const projects = new Map(rows.filter(r=>r.projectId).map(r=>[r.projectId,r.project]))
  const title = (row: ArchivedRow) => byId[row.id]?.title?.trim() || row.title?.trim() || row.id
  const term = query.toLowerCase().trim()
  const matched = rows.filter(row=>(!project || row.projectId===project) &&
    (!term || title(row).toLowerCase().includes(term) || row.id.toLowerCase().includes(term)))
  const pages = Math.ceil(matched.length / size)
  const pos = Math.max(0,Math.min(page,pages-1))
  const visible = matched.slice(pos*size,(pos+1)*size)
  const selected = matched.filter(row=>chosen.has(row.id))
  const toggle = (items: ArchivedRow[], on: boolean) => {
    const next = new Set(chosen)
    for (const {id} of items) { if (on) next.add(id); else next.delete(id) }
    select(next)
  }
  const reset = () => { change(0); select(new Set()) }
  const show = useCallback((fresh: ArchiveList) => {
    set(fresh)
    filter(old=>fresh.rows.some(row=>row.projectId===old)?old:'')
    select(new Set())
  },[])
  const run = useCallback(async (action:Exclude<Action,'delete'>, items: ArchivedRow[] = []) => {
    if (flight.current) return
    flight.current = true
    working(action)
    fail(undefined)
    notice(undefined)
    const ids = items.map(r=>r.id)
    try {
      if (action === 'preview') {
        const preview = await post<DeletionPreview>({action,ids})
        confirm({...preview,rows:items})
        return
      }
      if (action === 'restore') {
        const outcome = await post<BatchResult>({action,ids})
        notice(outcome.completed.length)
        fail(outcome.issue)
      }
      const [fresh] = await Promise.all([post<ArchiveList>({action:'list'}), sessions.refresh()])
      show(fresh)
    } catch (error) {
      confirm(undefined)
      fail(error instanceof Rejected ? error.issue : 'failed')
    } finally { flight.current = false; working(undefined) }
  },[sessions,show])
  useEffect(()=>{ void run('list') },[run])
  const remove = async () => {
    if (flight.current || !plan || !data) return
    flight.current = true
    working('delete')
    try {
      const outcome = await post<BatchResult>({action:'delete',ticket:plan.ticket})
      const deleted = new Set(outcome.completed)
      const remaining = [...plan.rows,...plan.related].filter(row=>!deleted.has(row.id))
      // The response includes confirmed child deletions even on partial failure.
      // 部分失败时也只移除后端确认已删除的会话，包括关联会话。
      show({...data,rows:data.rows.filter(row=>!deleted.has(row.id))})
      confirm(undefined)
      report({count:deleted.size,remaining,issue:outcome.issue})
      try { await sessions.refresh() }
      catch { report(current=>current && {...current,refreshFailed:true}) }
    } catch (error) {
      confirm(undefined)
      report({issue:error instanceof Rejected ? error.issue : 'failed'})
    } finally {
      flight.current = false
      working(undefined)
    }
  }
  const actions = (items: ArchivedRow[]) => <>
    <button className="ou-btn" disabled={busy || !items.length} onClick={()=>run('restore',items)}>{t('restore')}</button>
    {data?.canDelete && <button className="ou-btn ou-danger" disabled={busy || !items.length}
      onClick={()=>run('preview',items)}>{t('remove')}</button>}
  </>
  return <section className="ou-page" data-ov-archive-page="" aria-busy={busy}>
    <style>{styles}</style>
    <SettingsTabs label={t('title')} actions={<button disabled={busy} onClick={()=>run('list')}>↻ {t('refresh')}</button>}>
      <button className="vk-dir-row" aria-current="page">{t('archived')} {data && rows.length}</button>
    </SettingsTabs>
    <p>{t('retain')}</p>
    {data && !data.canDelete && <p role="status">{t('unsupported')}</p>}
    {(pending==='list' || pending==='restore') && <p role="status">{t(data?'working':'waiting')}</p>}
    {restored !== undefined && <p role="status">{t('restored')} · {restored}</p>}
    {issue && <p role="alert">{t(issue)}</p>}
    {data && <section className="ou-box">
      <div className="ou-line ou-inset">
        <input type="search" aria-label={t('search')} placeholder={t('search')} value={query} disabled={busy}
          onChange={e=>{search(e.target.value); reset()}}/>
        <select aria-label={t('project')} value={project} disabled={busy} onChange={e=>{filter(e.target.value); reset()}}>
          <option value="">{t('projects')}</option>
          {[...projects].map(([id,name])=><option key={id} value={id}>{name}</option>)}
        </select>
        <Pages index={pos} count={pages} change={change} t={t}/>
      </div>
      {!!matched.length && <div className="ou-line ou-inset ou-selection">
        <label><input type="checkbox" checked={visible.every(row=>chosen.has(row.id))} disabled={busy}
          onChange={e=>toggle(visible,e.target.checked)}/>{t('page')}</label>
        <button className="ou-link" disabled={busy} onClick={()=>toggle(matched,true)}>{t('all')} ({matched.length})</button>
        {!!selected.length && <button className="ou-link" disabled={busy} onClick={()=>select(new Set())}>{t('none')}</button>}
        <span className="ou-push">{t('selected')} {selected.length}</span>{actions(selected)}
      </div>}
      {matched.length ? <div className="ou-scroll"><table>
        <thead><tr><th>{t('session')}</th><th>{t('project')}</th><th>{t('created')}</th><th>{t('actions')}</th></tr></thead>
        <tbody>{visible.map(row=><tr key={row.id}>
          <td><label title={row.id}><input type="checkbox" checked={chosen.has(row.id)} disabled={busy}
            onChange={e=>toggle([row],e.target.checked)}/><span>{title(row)}</span></label></td>
          <td>{row.project || '—'}</td><td>{row.createdAt == null?'—':local(row.createdAt)}</td>
          <td><div className="ou-line">{actions([row])}</div></td>
        </tr>)}</tbody>
      </table></div> : <div className="ou-empty">{t(rows.length?'noMatches':'empty')}</div>}
    </section>}
    {plan && <Dialog title={t('remove')} close={()=>{if (!busy) confirm(undefined)}}>
      <strong>{t('warning')}</strong>
      {plan.schedules > 0 && <div data-archive-schedules={plan.schedules}>{t('schedules')} · {plan.schedules}</div>}
      <div>{t('selected')} · {plan.selected}</div>
      <ul>{plan.rows.map(row=><li key={row.id}>{title(row)} · {row.project || row.id}</li>)}</ul>
      {!!plan.related.length && <><strong>{t('related')} · {plan.related.length}</strong>
        <ul>{plan.related.map(row=><li key={row.id}>{t(row.origin==='side'?'side':'subagent')} · {title(row)}</li>)}</ul></>}
      <span>{t('saved')} · {plan.requests.toLocaleString()} {t('requests')} · {plan.tokens.toLocaleString()} Token</span>
      <footer><button className="ou-btn" disabled={busy} onClick={()=>confirm(undefined)}>{t('cancel')}</button>
        <button className="ou-btn ou-danger" disabled={busy} onClick={remove}>{t(busy?'working':'remove')}</button></footer>
    </Dialog>}
    {result && <Dialog title={t('deletionResult')} close={()=>report(undefined)}>
      <div className="ou-archive-result">
        {result.count !== undefined && <strong>{t('deleted')} · {result.count}</strong>}
        {!!result.count && <p>{t('retained')}</p>}
        {result.issue && <p role="alert">{t(result.issue)}</p>}
        {!!result.remaining?.length && <>
          <strong>{t('notDeleted')} · {result.remaining.length}</strong>
          <ul>{result.remaining.map(row=><li key={row.id}>{title(row)}</li>)}</ul>
        </>}
        {result.refreshFailed && <p role="alert">{t('refreshFailed')}</p>}
      </div>
      <footer><button className="ou-btn ou-primary" onClick={()=>report(undefined)}>{t('ok')}</button></footer>
    </Dialog>}
  </section>
}
