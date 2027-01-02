import { callGroups, toolSurface, bridge, allowsCall, type Options } from './tool-access.ts'
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { SettingsTabs } from '../settings/tabs.tsx'
import { Dialog } from '../usage/components.tsx'
import type { GroupForm } from '../project-groups/store.ts'
import { initialLayout } from '../project-groups/layout.ts'
import {
  attention, surfaces,
  botRole, canAssign, isBotRole,
  endpoint,
  limits,
  reviewTools,
  working,
  type Quote,
  type Job,
  type Note,
  type Preview,
  type Role,
  type View,
  type Workspace,
} from './contracts.ts'
import type { CollabText, Key } from './locales.ts'
import { Rooms } from './room.tsx'
import shared from '../usage/usage.css'
import css from './page.css'

interface Props {
  directory: { catalogState: import('../model-manager/selector.ts').PickerCatalog; readCatalog(): Promise<unknown> }
  assistant: import('./assistant/client.js').Assistant
  sessions: { list: { getSnapshot(): { byId: Record<string, { title?: string }> } } }
  form: GroupForm
  t: CollabText
  open: (id: string) => void
}
type Body = Record<string, unknown>
async function post<T>(body: Body): Promise<T> {
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  })
  const result = await r.json()
  if (!r.ok) throw new Error(result.issue)
  return result
}
const issues: Record<string, Key> = {
  image: 'imageError',
  turn: 'errorTurn',
  busy: 'busy',
  changed: 'changed',
  missing: 'changed',
  duplicate: 'duplicate',
  invalid: 'invalid',
  sandbox: 'sandbox',
  unsupported: 'unsupported',
  checkout: 'checkout',
  revoked: 'revoked',
  delivery: 'delivery',
  pricing: 'pricing',
  budget: 'budget',
  route: 'routeError',
  dependency: 'dependency',
  large: 'large',
  conflict: 'conflict',
  untested: 'untested',
  dirty: 'dirty',
  diverged: 'diverged',
  empty: 'empty',
  role: 'noRole',
}
const roleTitle = (r: Role, t: CollabText) =>
  r.name ===
  (
    {
      develop: 'Development',
      review: 'Review',
      office: 'Documents',
      research: 'Research',
      test: 'Verification',
    } as Record<string, string>
  )[r.id]
    ? t(r.id === 'review' ? 'reviewRole' : (r.id as Key))
    : r.name
const stamp = (job: Job) => ({ id: job.id, revision: job.revision })
const at = (space: Workspace) => ({ workspace: space.id, root: space.root })
const tabs = ['execution', 'workflows', 'tasks', 'memory', 'follow'] as const
const filters = ['all', 'pending', 'live', 'later', 'finished', 'archived'] as const
type Filter = (typeof filters)[number]
function matches(j: Job, f: Filter) {
  if (j.archived) return f === 'archived'
  if (f === 'pending') return attention(j)
  if (f === 'live') return working(j.status) || j.status === 'waiting'
  if (f === 'later') return !!j.due
  if (f === 'finished') return j.status === 'done' || j.status === 'cancelled'
  return f === 'all'
}
type Modal =
  | { kind: 'job'; job?: Job; edit?: boolean; roleId?: string; patch?: string }
  | { kind: 'note'; job?: Job; note?: Note; skill: boolean }
  | { kind: 'preview'; job: Job; preview: Preview }
  | { kind: 'continue'; job: Job; label: 'continue' }
  | { kind: 'confirm'; label: Key; detail: ReactNode; body: Body }
type Save = (action: string, body?: Body) => Promise<void | boolean>
function Button({
  children,
  onClick,
  primary = false,
  disabled = false,
}: {
  children: ReactNode
  onClick: () => void
  primary?: boolean
  disabled?: boolean
}) {
  return (
    <button type="button" disabled={disabled} className={'ou-btn' + (primary ? ' oc-primary' : '')} onClick={onClick}>
      {children}
    </button>
  )
}

export function CollaborationPage(props: Props) {
  const { t, assistant } = props
  return (
    <section data-ov-collaboration="" className="ou-page oc">
      <style>{shared + css}</style>
      <div className="oc-entry">
        <div className="oc-main">
          <img src={assistant.logo} alt="" width="40" height="40" />
          <span><strong>OpenVulcan Bot</strong><small>{t('homeHelp')}</small></span>
          <Button primary onClick={() => assistant.openCoBot()}>{t('home')}</Button>
        </div>
        <div className="oc-guide">
          <p className="oc-guide-title">{t('startHere')}</p>
          <ol className="oc-steps">
            <li className="oc-step">
              <span className="oc-step-index" aria-hidden="true">1</span>
              <span className="oc-step-body">
                <strong>{t('stepChat')}</strong>
                <small>{t('stepChatHelp')}</small>
              </span>
            </li>
            <li>
              <button type="button" className="oc-row oc-step" onClick={() => assistant.openHub('assistant')}>
                <span className="oc-step-index" aria-hidden="true">2</span>
                <span className="oc-step-body">
                  <strong>{t('console')}</strong>
                  <small>{t('stepManageHelp')}</small>
                </span>
                <span className="oc-step-arrow" aria-hidden="true">›</span>
              </button>
            </li>
            <li>
              <button type="button" className="oc-row oc-step" onClick={assistant.openWorkflows}>
                <span className="oc-step-index" aria-hidden="true">3</span>
                <span className="oc-step-body">
                  <strong>{t('advanced')}</strong>
                  <small>{t('stepAdvancedHelp')}</small>
                </span>
                <span className="oc-step-arrow" aria-hidden="true">›</span>
              </button>
            </li>
          </ol>
        </div>
        <p className="oc-entry-hint">{t('dockHint')}</p>
      </div>
    </section>
  )
}

export function Workflows({t, directory, form, sessions, open, back, scope}: Props & {back(): void; scope?: {id: string; group: boolean}}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>(scope ? scope.group ? 'workflows' : 'execution' : 'tasks')
  const [executor, filterBot] = useState(scope && !scope.group ? botRole(scope.id) : '')
  const [roomId, selectRoom] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [board, set] = useState<View>()
  const [text, search] = useState('')
  const [workspace, select] = useState('')
  const [group, choose] = useState('')
  const [modal, dialog] = useState<Modal>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Key>()
  const [focus, expand] = useState('')
  const [repo, configure] = useState('')
  const [session, bind] = useState('')
  const [continuation, setContinuation] = useState('')
  const [minutes, delay] = useState(60)
  const seq = useRef(0)
  const active = useRef(false)
  const version = useRef('')
  const settings = useSyncExternalStore(
    (fn) => form.subscribe(fn),
    () => form.getSnapshot()
  )
  const groups = (settings.value?.projectGroupLayout ?? initialLayout).groups.filter((g) => g.name)
  const bot = scope && !scope.group ? board?.roles.find(r => r.id === botRole(scope.id)) : undefined
  const names = new Map(board?.roles.map(r => [r.id, roleTitle(r, t)]))
  for (const j of board?.jobs ?? []) if (j.roleId && !names.has(j.roleId)) names.set(j.roleId, j.policy?.name ?? j.roleId)
  const selected = groups.find((g) => g.id === group)
  const spaces = board?.spaces.filter((s) => !selected || selected.projects.includes(s.id)) ?? []
  const w = spaces.find((s) => s.id === workspace) ?? spaces[0]
  const title = (id: string) => sessions.list.getSnapshot().byId[id]?.title || id
  const name = (id: string) => board?.spaces.find((s) => s.id === id)?.title ?? id
  const activeRoom = board?.bots?.rooms.find(r => r.id === roomId)
  const groupRooms = scope?.group ? new Set(board?.bots?.rooms.filter(r => r.crewId === scope.id).map(r => r.id)) : undefined
  const rows =
    board?.jobs.filter(
      (j) =>
        (!groupRooms || (!!j.room && groupRooms.has(j.room))) &&
        (!executor || j.roleId === executor) &&
        (!workspace || workspace === j.workspace) &&
        (!selected || selected.projects.includes(j.workspace)) &&
        (j.title + ' ' + j.brief + ' ' + name(j.workspace)).toLowerCase().includes(text.toLowerCase().trim())
    ) ?? []
  const explain = (e: unknown) =>
    setError(e instanceof Error && Object.hasOwn(issues, e.message) ? issues[e.message] : 'failure')
  async function refresh() {
    if (active.current) return
    const n = ++seq.current
    try {
      const value = await post<View | { version: string }>({ action: 'list', version: version.current })
      if (n === seq.current) {
        if (!version.current) setError(undefined)
        if ('jobs' in value) {
          version.current = value.version
          set(value)
        } else set((old) => old && { ...old })
      }
    } catch (e) {
      if (n === seq.current) explain(e)
    }
  }
  const inFlight = tab === 'workflows' && board?.bots?.rooms.some((r) => r.active?.state === 'running')
  useEffect(() => {
    if (modal) return
    void refresh()
    const timer = setInterval(
      () => {
        if (!document.hidden && !modal) void refresh()
      },
      inFlight ? 750 : 5000
    )
    return () => {
      clearInterval(timer)
      seq.current++
    }
  }, [!!modal, inFlight])
  const close = () => {
    if (!active.current) {
      dialog(undefined)
      setError(undefined)
    }
  }
  const save: Save = async (action, body = {}) => {
    if (active.current) return
    active.current = true
    seq.current++
    setBusy(true)
    setError(undefined)
    try {
      if (action === 'inspect') {
        const preview = await post<Preview>({ ...body, action })
        dialog({ kind: 'preview', preview, job: board!.jobs.find((j) => j.id === body.id)! })
      } else {
        const next = await post<View>({ ...body, action })
        version.current = next.version
        set(next)
        dialog(undefined)
        if (action === 'link' || action === 'create') {
          setTab('tasks')
          if (body.roleId !== executor) filterBot('')
          setFilter('all')
          select('')
          choose('')
          search('')
        }
        if (action === 'profile') back()
        if (action === 'repo') configure('')
        if (action === 'team' && (body.op === 'create' || body.op === 'adopt')) selectRoom(next.bots!.rooms[0]!.id)
        return true
      }
    } catch (e) {
      explain(e)
    } finally {
      active.current = false
      setBusy(false)
    }
  }
  const confirm = (label: Key, detail: ReactNode, body: Body) => dialog({ kind: 'confirm', label, detail, body })
  const place = (
    <select
      aria-label={t('space')}
      value={workspace}
      onChange={(e) => {
        select(e.currentTarget.value)
        bind('')
      }}
    >
      <option value="">{tab === 'follow' ? t('space') : t('space') + ' · ' + t('all')}</option>
      {spaces.map((s) => (
        <option value={s.id} key={s.id}>
          {s.title}
        </option>
      ))}
    </select>
  )
  const selectedRows = rows.filter((j) => matches(j, filter))
  const message = error && <p role="alert">{t(error)}</p>
  function buttons(j: Job) {
    const invoke = (op: string, more: Body = {}) => save(op, { ...stamp(j), ...more })
    const role = board?.roles.find((r) => r.id === j.roleId)
    const review = board?.roles.find((r) => r.id === 'review' && r.review) ?? board?.roles.find((r) => r.review)
    return (
      <div className="ou-line oc-controls">
        {j.room && board?.bots?.rooms.some((r) => r.id === j.room) && (
          <Button
            onClick={() => {
              selectRoom(j.room!)
              setTab('workflows')
            }}
          >
            {t('openChat')}
          </Button>
        )}
        {j.session && <Button onClick={() => open(j.session!)}>{t('open')}</Button>}
        {j.owner && <Button onClick={() => open(j.owner!)}>{t('source')}</Button>}
        {!j.archived && (
          <>
            {j.status === 'draft' && (
              <>
                {!j.combine && (
                  <Button onClick={() => dialog({ kind: 'job', job: j, edit: true })}>{t('edit')}</Button>
                )}
                {role && (
                  <Button
                    primary
                    onClick={() =>
                      confirm(
                        'send',
                        <>
                          {t('sendNotice')}
                          <pre>{j.brief}</pre>
                          {name(j.workspace)} · {roleTitle(role, t)} ·{' '}
                          {role.route ? role.route.provider + ' / ' + role.route.model : t('host')}
                          {(role.review || !!role.tools.length) && <p>{t('standard')}</p>}
                          {j.isolated && <p>{t('isolated')}</p>}
                        </>,
                        { ...stamp(j), action: 'queue', previous: role }
                      )
                    }
                  >
                    {t('send')}
                  </Button>
                )}
                <Button onClick={() => invoke('accept', { manual: true })}>{t('complete')}</Button>
              </>
            )}
            {j.status === 'waiting' && j.resumeAfter === undefined && (
              <Button onClick={() => invoke('pause')}>{t('pause')}</Button>
            )}
            {!['review', 'done', 'cancelled', 'stopping'].includes(j.status) && (
              <Button
                onClick={() =>
                  confirm(j.link ? 'unlink' : 'stop', t(j.link ? 'linkedNotice' : 'stopNotice'), {
                    ...stamp(j),
                    action: 'stop',
                  })
                }
              >
                {t(j.link ? 'unlink' : 'stop')}
              </Button>
            )}
            {j.status === 'review' && (
              <Button primary onClick={() => invoke('accept')}>
                {t('accept')}
              </Button>
            )}
            {!j.link &&
              j.policy &&
              j.end !== undefined &&
              j.result &&
              !j.merged &&
              ['review', 'done', 'failed'].includes(j.status) &&
              !board?.jobs.some(
                (x) =>
                  x.session === j.session &&
                  x.resumeAfter === j.end &&
                  (x.message || working(x.status) || x.status === 'waiting')
              ) && (
                <Button
                  onClick={() => {
                    setContinuation('')
                    dialog({ kind: 'continue', job: j, label: 'continue' })
                  }}
                >
                  {t('continue')}
                </Button>
              )}
            {j.result && j.owner && board?.coordinators.some((c) => c.id === j.owner) && (
              <Button
                disabled={j.acknowledged}
                onClick={() =>
                  confirm(
                    'back',
                    <>
                      {t('shareNotice')} · {title(j.owner!)}
                      <pre>{j.result}</pre>
                    </>,
                    { ...stamp(j), action: 'return' }
                  )
                }
              >
                {t(j.acknowledged ? 'shared' : 'back')}
              </Button>
            )}
            <Button onClick={() => dialog({ kind: 'job', job: j })}>
              {t(['uncertain', 'failed', 'cancelled'].includes(j.status) ? 'again' : 'branch')}
            </Button>
            {review && !j.tree && (
              <Button onClick={() => dialog({ kind: 'job', job: j, roleId: review.id })}>{t('reviewRole')}</Button>
            )}
            {j.tree && !j.merged && ['review', 'done'].includes(j.status) && (
              <Button onClick={() => invoke('inspect')}>{t('inspect')}</Button>
            )}
            {j.result && (
              <>
                <Button onClick={() => navigator.clipboard.writeText(j.result!).catch(explain)}>
                  {t('receiptLink')}
                </Button>
                <Button onClick={() => dialog({ kind: 'note', job: j, skill: false })}>{t('note')}</Button>
                <Button onClick={() => dialog({ kind: 'note', job: j, skill: true })}>{t('skill')}</Button>
              </>
            )}
          </>
        )}
        {!working(j.status) && j.status !== 'waiting' && (
          <Button onClick={() => invoke('archive')}>{t(j.archived ? 'restore' : 'archive')}</Button>
        )}
        {j.archived && (
          <Button onClick={() => confirm('remove', t('deleteNotice'), { ...stamp(j), action: 'remove' })}>
            {t('remove')}
          </Button>
        )}
      </div>
    )
  }
  function card(j: Job) {
    const role = j.policy ?? board?.roles.find((r) => r.id === j.roleId)
    const route = j.executedRoute ?? j.route ?? role?.route
    return (
      <article key={j.id} data-job={j.status}>
        <button className="oc-row" aria-expanded={j.id === focus} onClick={() => expand(j.id === focus ? '' : j.id)}>
          <span className="oc-title">
            {j.parent ? '↳ ' : ''}
            {j.title}
            <small>
              {name(j.workspace)}
              {role ? ' · ' + roleTitle(role, t) : ''}
              {j.link ? ' · ' + t('linked') : ''}
              {route ? ' · ' + route.model : ''}
            </small>
          </span>
          <span className="oc-meter">
            {j.meter && (
              <>
                {j.meter.total.toLocaleString()} Token
                <small>
                  {!j.meter.requests
                    ? t('unknown')
                    : j.meter.unknown
                      ? t('unknown') + ' ' + j.meter.unknown
                      : '$' + j.meter.cost.toFixed(5)}
                </small>
              </>
            )}
          </span>
          <span className="ou-tag" data-warn={attention(j)}>
            {t(j.status)}
          </span>
          <small>{new Date(j.updated).toLocaleString()}</small>
          <span>{focus === j.id ? '⌃' : '⌄'}</span>
        </button>
        {focus === j.id && (
          <div className="oc-detail">
            {j.parent && (
              <p>
                {t('parent')} · {board?.jobs.find((d) => d.id === j.parent)?.title}
              </p>
            )}
            {j.source && (
              <a href={j.source} target="_blank" rel="noreferrer">
                {j.source}
              </a>
            )}
            <pre>{j.brief}</pre>
            {j.depends.length > 0 && (
              <p>
                {t('depends')} ·{' '}
                {j.depends
                  .map((d) => {
                    const parent = board?.jobs.find((q) => q.id === d)
                    return parent ? parent.title + ' · ' + t(parent.status) : t('revoked')
                  })
                  .join(' / ')}
              </p>
            )}
            {route && (
              <p>
                {route.provider} / {route.model} {route.reasoningEffort} · {t('steps')} {j.steps ?? 0} /{' '}
                {role?.steps ?? '—'}
              </p>
            )}
            {j.tree && (
              <p>
                {t('tree')} · {j.tree.path} · {j.tree.branch} {j.merged && t('merged') + ' ' + j.merged}
              </p>
            )}
            {j.issue && <p role="status">{t(issues[j.issue] ?? 'failure')}</p>}
            {j.result && (
              <>
                <strong>{t('result')}</strong>
                <pre>{j.result}</pre>
              </>
            )}
            {!j.archived && (
              <div className="ou-line">
                <label>
                  {t('minutes')}
                  <input type="number" min="1" value={minutes} onChange={(e) => delay(e.target.valueAsNumber)} />
                </label>
                <Button disabled={!minutes} onClick={() => save('remind', { ...stamp(j), minutes })}>
                  {t('snooze')}
                </Button>
                {j.due && (
                  <>
                    {new Date(j.due).toLocaleString()}
                    <Button onClick={() => save('remind', stamp(j))}>{t('clear')}</Button>
                  </>
                )}
              </div>
            )}
            {buttons(j)}
          </div>
        )}
      </article>
    )
  }
  return (
    <section className="ou-page oc" data-ov-collaboration="" aria-busy={busy}>
      <style>{shared + css}</style>
      <SettingsTabs label={t('title')} actions={<><button onClick={refresh}>{t('refresh')}</button><button onClick={back}>{t('backSettings')}</button></>}>
        {tabs.filter(k=>(!scope || (k!=='memory' && k!=='follow')) && (k!=='execution'||(scope && !scope.group)) && (k!=='memory'||board?.memoryInstalled)).map((k) => (
          <button
            key={k}
            className="vk-dir-row"
            aria-current={tab === k ? 'page' : undefined}
            onClick={() => setTab(k)}
          >
            {k === 'workflows' && scope ? t('orchestrate') : t(k)}
          </button>
        ))}
      </SettingsTabs>
      {!modal && message}
      {!board && !error && (
        <div className="ou-loading">
          {t('loading')}
          <div role="progressbar">
            <div />
          </div>
        </div>
      )}
      {board && (
        <fieldset disabled={busy}>
          {tab === 'execution' && (bot ?
            <section className="oc-box oc-stack oc-profile">
              <RoleForm key={bot.id} value={bot} {...{t, directory, board, save}} />
            </section> : <p role="status">{t('rosterUnavailable')}</p>)}
          {tab === 'workflows' && (
            <Rooms
              {...{ board, t, roomId, selectRoom, title }}
              roleName={(r) => roleTitle(r, t)}
              crewId={activeRoom && activeRoom.crewId !== scope?.id ? undefined : scope?.id}
              command={async (body) => !!(await save('team', body))}
              summary={async (body) => {
                try {
                  return (await post<{ summary: string }>({ ...body, action: 'summary', thread: true })).summary
                } catch (e) {
                  explain(e)
                }
              }}
              showJob={(id) => {
                setTab('tasks')
                setFilter(board.jobs.find((j) => j.id === id)?.archived ? 'archived' : 'all')
                select('')
                choose('')
                search('')
                filterBot('')
                expand(id)
              }}
              confirm={(label, detail, body) => confirm(label, detail, { ...body, action: 'team' })}
            />
          )}
          {tab === 'tasks' && (
            <>
              <div className="ou-line">
                <input
                  type="search"
                  placeholder={t('search')}
                  value={text}
                  onChange={(e) => search(e.target.value)}
                />
                {groups.length > 0 && (
                  <select
                    aria-label={t('project')}
                    value={group}
                    onChange={(e) => {
                      choose(e.target.value)
                      select('')
                    }}
                  >
                    <option value="">{t('project')}</option>
                    {groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                )}
                {place}
                <select aria-label={t('allBots')} value={executor} onChange={e=>filterBot(e.target.value)}>
                  <option value="">{t('allBots')}</option>
                  {[...names].map(([id, label])=><option key={id} value={id}>{label}</option>)}
                </select>
                <span className="ou-push" />
                {!scope?.group && (
                  <Button primary disabled={!w} onClick={() => dialog({ kind: 'job', roleId: executor || undefined })}>
                    ＋ {t('newTask')}
                  </Button>
                )}
              </div>
              <div className="ou-tabs">
                {filters.map((f) => (
                  <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
                    {t(f)} {rows.filter((j) => matches(j, f)).length}
                  </button>
                ))}
              </div>
              <section className="ou-box">
                {selectedRows.length ? selectedRows.map(card) : <p className="oc-empty">{t('empty')}</p>}
              </section>

            </>
          )}
          {tab === 'memory' && board.memoryInstalled && (
            <>
              <label>
                <input
                  type="checkbox"
                  checked={board.learning}
                  onChange={(e) => save('learning', { enabled: e.target.checked })}
                />
                {t('learn')}
              </label>
              <div className="ou-line">
                <Button disabled={!board.spaces.length} onClick={() => dialog({ kind: 'note', skill: false })}>
                  {t('newNote')}
                </Button>
                <Button disabled={!board.spaces.length} onClick={() => dialog({ kind: 'note', skill: true })}>
                  {t('newSkill')}
                </Button>
              </div>
              <p>{t('noteHelp')}</p>
              <section className="ou-box">
                {board.notes.length ? (
                  board.notes.map((n) => (
                    <article key={n.id} className="ou-line ou-inset">
                      <div className="oc-title">
                        {n.title}
                        <small>
                          {name(n.workspace)} · {n.skill ? 'SKILL.md' : t('memory')}
                        </small>
                      </div>
                      <span className="ou-tag">{t(n.active ? 'active' : 'draft')}</span>
                      <Button onClick={() => dialog({ kind: 'note', note: n, skill: n.skill })}>{t('edit')}</Button>
                      <Button onClick={() => confirm('remove', n.title, { action: 'forget', id: n.id, previous: n })}>
                        {t('remove')}
                      </Button>
                    </article>
                  ))
                ) : (
                  <p className="oc-empty">{t('empty')}</p>
                )}
              </section>
            </>
          )}
          {tab === 'follow' && (
            <>
              <div className="ou-line">
                {place}
                {w && <small>{w.title}</small>}
              </div>
              <section className="ou-box ou-inset oc-stack">
                <strong>{t('coordinator')}</strong>
                <p>{t('coordHelp')}</p>
                {w && (
                  <div className="ou-line">
                    <select value={session} aria-label={t('session')} onChange={(e) => bind(e.target.value)}>
                      <option value="">{t('session')}</option>
                      {w.sessions.map((id) => (
                        <option key={id} value={id}>
                          {title(id)}
                        </option>
                      ))}
                    </select>
                    <Button
                      disabled={!w.sessions.includes(session)}
                      onClick={() => save('coordinate', { ...at(w), session, enabled: true })}
                    >
                      {t('add')}
                    </Button>
                  </div>
                )}
                {board.coordinators.map((c) => (
                  <div key={c.id} className="ou-line">
                    <button className="ou-link" onClick={() => open(c.id)}>
                      {title(c.id)}
                    </button>
                    <Button onClick={() => save('coordinate', { ...c, session: c.id, enabled: false })}>
                      {t('remove')}
                    </Button>
                  </div>
                ))}
              </section>
              <section className="ou-box ou-inset oc-stack">
                <strong>{t('github')}</strong>
                <p>{t('repoHelp')}</p>
                {w && (
                  <div className="ou-line">
                    <input value={repo} placeholder="owner/repository" onChange={(e) => configure(e.target.value)} />
                    <Button disabled={!repo} onClick={() => save('repo', { ...at(w), repo, enabled: true })}>
                      {t('add')}
                    </Button>
                    <Button disabled={!board.repos.length} onClick={() => save('sync')}>
                      {t('sync')}
                    </Button>
                    {board.checked && <small>{new Date(board.checked).toLocaleString()}</small>}
                    {board.githubError && <p role="alert">{t('failure')}</p>}
                  </div>
                )}
                {board.repos.map((r) => (
                  <div key={r.repo + r.workspace} className="ou-line">
                    {name(r.workspace)} · {r.repo}
                    <Button onClick={() => save('repo', { ...r, enabled: false })}>{t('remove')}</Button>
                  </div>
                ))}
              </section>
            </>
          )}
        </fieldset>
      )}
      {modal && board && (
        <Dialog
          title={t(
            modal.kind === 'job'
              ? modal.edit
                ? 'edit'
                : modal.job
                  ? 'handoff'
                  : 'newTask'
                : modal.kind === 'note'
                  ? modal.skill
                    ? 'skill'
                    : 'note'
                  : modal.kind === 'preview'
                    ? 'inspect'
                    : modal.label
          )}
          close={close}
        >
          <fieldset disabled={busy}>
            {message}
            {modal.kind === 'job' && <JobForm {...modal} t={t} board={board} initial={w} title={title} save={save} />}
            {modal.kind === 'note' && <NoteForm board={board!} t={t} {...modal} save={save} />}
            {modal.kind === 'continue' && (
              <>
                <p>{t('resumeHelp')}</p>
                <strong>
                  {modal.job.title} · {modal.job.route?.model}
                </strong>
                <textarea
                  rows={5}
                  aria-label={t('continue')}
                  value={continuation}
                  onChange={(e) => setContinuation(e.target.value)}
                  maxLength={limits.brief}
                />
                <Button
                  primary
                  disabled={!continuation.trim()}
                  onClick={() => save('continue', { ...stamp(modal.job), brief: continuation })}
                >
                  {t('send')}
                </Button>
              </>
            )}
            {modal.kind === 'confirm' && (
              <>
                <div>{modal.detail}</div>
                <Button primary onClick={() => save(String(modal.body.action), modal.body)}>
                  {t(modal.label)}
                </Button>
              </>
            )}
            {modal.kind === 'preview' && (
              <>
                <code>{modal.preview.head}</code>
                <pre>{modal.preview.summary}</pre>
                <pre>{modal.preview.patch}</pre>
                {modal.preview.canMerge && board.roles.some((r) => r.review) && (
                  <Button
                    onClick={() =>
                      dialog({
                        kind: 'job',
                        job: modal.job,
                        roleId: board.roles.find((r) => r.review)!.id,
                        patch: modal.preview.head + '\n' + modal.preview.patch,
                      })
                    }
                  >
                    {t('reviewRole')}
                  </Button>
                )}
                {modal.preview.reason ? (
                  <p>{t(issues[modal.preview.reason] ?? 'failure')}</p>
                ) : (
                  <>
                    <p>{t('mergeNotice')}</p>
                    <Button primary onClick={() => save('merge', { ...stamp(modal.job), head: modal.preview.head })}>
                      {t('merge')}
                    </Button>
                  </>
                )}
              </>
            )}
            <Button onClick={close}>{t('cancel')}</Button>
          </fieldset>
        </Dialog>
      )}
    </section>
  )
}

interface Form {
  t: CollabText
  board: View
  save: Save
}
function JobForm({
  t,
  board,
  initial,
  job,
  edit,
  roleId,
  patch,
  save,
  title,
}: Form & {
  initial?: Workspace
  patch?: string
  job?: Job
  roleId?: string
  edit?: boolean
  title(id: string): string
}) {
  const [space, choose] = useState(job?.workspace ?? initial?.id ?? '')
  const [name, rename] = useState(job?.title ?? '')
  const [brief, write] = useState(
    patch ? patch : [job?.brief, !edit && job?.result].filter(Boolean).join('\n\n').slice(0, limits.brief)
  )
  const [role, select] = useState(roleId ?? job?.roleId ?? board.roles.find(r =>
    initial && canAssign(board, r.id, initial.id, initial.root))?.id ?? '')
  const [session, bind] = useState('')
  const [busy, wait] = useState(false)
  const [failed, error] = useState(false)
  const [deps, depend] = useState<string[]>(edit ? job!.depends : [])
  const [owner, assign] = useState('')
  const [isolated, isolate] = useState(edit ? !!job?.isolated : false)
  const w = board.spaces.find((s) => s.id === space)
  const room = edit && job?.room ? board.bots?.rooms.find(r=>r.id===job.room) : undefined
  const allowed = (id: string) => !!w && canAssign(board, id, w.id, w.root) && (!room || room.workers.includes(id))
  const body = w && { ...at(w), owner, roleId: role, brief, title: name, isolated, depends: deps }
  async function read() {
    if (!body) return
    wait(true)
    error(false)
    try {
      write((await post<{ summary: string }>({ ...body, action: 'summary', session })).summary)
    } catch {
      error(true)
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <label>
        {t('space')}
        <select
          value={space}
          disabled={edit || busy}
          onChange={(e) => {
            choose(e.target.value)
            bind('')
          }}
        >
          {board.spaces.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title}
            </option>
          ))}
        </select>
      </label>
      {!edit && w && (
        <>
          <label>
            {t('session')}
            <select
              value={session}
              disabled={busy}
              onChange={(e) => {
                bind(e.target.value)
                if (e.target.value && !name) rename(title(e.target.value).slice(0, limits.title))
              }}
            >
              <option value="">—</option>
              {w.sessions.map((id) => (
                <option key={id} value={id}>
                  {title(id)}
                </option>
              ))}
            </select>
          </label>
          {session && (
            <>
              <div className="ou-line">
                <Button disabled={busy} onClick={read}>
                  {t('read')}
                </Button>
                <Button
                  disabled={busy || !name.trim()}
                  onClick={() =>
                    save('link', { ...body, session, brief: brief || name, roleId: '', isolated: false, depends: [] })
                  }
                >
                  {t('link')}
                </Button>
              </div>
              <p>{t('linkedNotice')}</p>
            </>
          )}
        </>
      )}
      {!edit && board.coordinators.length > 0 && (
        <label>
          {t('coordinator')}
          <select value={owner} onChange={(e) => assign(e.target.value)}>
            <option value="">—</option>
            {board.coordinators.map((c) => (
              <option key={c.id} value={c.id}>
                {title(c.id)}
              </option>
            ))}
          </select>
        </label>
      )}
      {failed && <p role="alert">{t('failure')}</p>}
      <label>
        {t('subject')}
        <input maxLength={limits.title} value={name} onChange={(e) => rename(e.target.value)} />
      </label>
      <label>
        {t('brief')}
        <textarea
          disabled={busy}
          rows={6}
          value={brief}
          maxLength={limits.brief}
          onChange={(e) => write(e.target.value)}
        />
      </label>
      <label>
        {t('role')}
        <select value={role} onChange={(e) => select(e.target.value)}>
          {!board.roles.some(r=>r.id===role) && <option value={role} disabled>{t('noRole')}</option>}
          {board.roles.map((r) => (
            <option key={r.id} value={r.id} disabled={!allowed(r.id)}>
              {roleTitle(r, t)}
            </option>
          ))}
        </select>
      </label>
      {!allowed(role) && <small>{t('rosterUnavailable')}</small>}
      {(board.worktrees || isolated) && (
        <label>
          <input type="checkbox" checked={isolated} onChange={(e) => isolate(e.target.checked)} />
          {t('isolated')}
        </label>
      )}
      {!board.worktrees && <small>{t('enableTree')}</small>}
      {board.jobs.length > 0 && (
        <details>
          <summary>
            {t('depends')} · {deps.length}
          </summary>
          {board.jobs
            .filter(
              (j) =>
                deps.includes(j.id) ||
                ((!edit || job?.id !== j.id) &&
                  !j.archived &&
                  !['cancelled', 'failed', 'uncertain'].includes(j.status))
            )
            .map((j) => (
              <label key={j.id}>
                <input
                  type="checkbox"
                  checked={deps.includes(j.id)}
                  onChange={(e) => depend(e.target.checked ? [...deps, j.id] : deps.filter((id) => id !== j.id))}
                />
                {j.title}
              </label>
            ))}
        </details>
      )}
      <p>{t('notice')}</p>
      <Button
        primary
        disabled={
          busy ||
          !body ||
          brief.length > limits.brief ||
          !name.trim() ||
          !brief.trim() ||
          !allowed(role) || !board.roles.some((r) => r.id === role)
        }
        onClick={() =>
          save(edit ? 'revise' : 'create', { ...body, ...(edit && job ? stamp(job) : { parent: job?.id }) })
        }
      >
        {t(edit ? 'save' : 'planning')}
      </Button>
    </>
  )
}

function RoleForm({ t, value, board, save, directory }: Form & Pick<Props, 'directory'> & { value: Role }) {
  const [original] = useState(value)
  const [r, set] = useState(original)
  const [options, show] = useState<Options>()
  const [retry, refresh] = useState(0)
  const [failed, failure] = useState(false)
  const [search, filter] = useState('')
  const [custom, customize] = useState(!!r.tools.length)
  const [resetCalls, inheritCalls] = useState(false)
  const previousMode = useRef<{ custom: boolean; tools: string[] } | undefined>(undefined)
  useEffect(() => {
    let live = true
    failure(false)
    void post<Options>({ action: 'skills', id: r.id })
      .then(data => { if (live) show(data) })
      .catch(() => { if (live) failure(true) })
    return () => { live = false }
  }, [retry, r.id])
  const tools = (options?.tools ?? board.tools).filter(name => !bridge(name) && (!r.review || reviewTools.includes(name)))
  const calls = options?.calls.map(row => row.id) ?? []
  const packs = callGroups(calls)
  const active = r.calls ?? (resetCalls || original.review ? calls : calls.filter(id => allowsCall(original, id)))
  const skills = options?.skills ?? []
  const query = search.trim().toLowerCase()
  function choices(key: 'tools' | 'skills' | 'calls', names: string[], selected: string[], inherited: boolean) {
    const items = [...new Set([...names, ...selected])].sort()
    const label = (name: string) => {
      const id = name.replace(/^media_run\//, '')
      const title = key === 'skills' ? undefined : ({
        web_search: 'webSearch', web_fetch: 'webFetch', search: 'webSearch', fetch: 'webFetch', image_gen: 'imageTool',
        media_list: 'mediaList', media_config: 'mediaConfig', speech: 'speech', video_gen: 'videos', transcribe: 'transcribe',
        env: 'environmentTool', read: 'readFile', glob: 'globFiles', grep: 'grepFiles',
      } as Record<string,Key>)[id]
      return title ? t(title) + ' · ' + name : name
    }
    const matches = items.filter(name => label(name).toLowerCase().includes(query))
    if (query && !matches.length) return null
    const max = key === 'skills' ? limits.references : limits[key]
    return <details className="oc-options" open={!!query || key === 'calls' || selected.some(id => !names.includes(id))}>
      <summary>{t(key)} · {selected.filter(id => names.includes(id)).length}/{names.length} {inherited && t('inheritTools')}</summary>
      <div className="oc-choices">
        {!matches.length && <small>{t('empty')}</small>}
        {matches.map(id => {
          const checked = selected.includes(id)
          const missing = !names.includes(id)
          return <label key={id} data-unavailable={missing} title={id}>
            <input type="checkbox" checked={checked} disabled={!checked && (missing || selected.length >= max)}
              onChange={() => {
                const next = checked ? selected.filter(x => x !== id) : [...selected, id]
                if (key === 'tools') customize(true)
                set({ ...r, [key]: next })
              }}/>
            <span>{label(id)} {missing && <small>· {t('unavailable')}</small>}</span>
          </label>
        })}
      </div>
      {!inherited && key !== 'skills' && <Button onClick={() => {
        if (key === 'tools') customize(false)
        if (key === 'calls') inheritCalls(true)
        set({ ...r, [key]: key === 'tools' ? [] : undefined })
      }}>{t('inheritTools')}</Button>}
    </details>
  }
  const missingTools = custom && !r.tools.some(name => tools.includes(name))
  const store = directory.catalogState
  const catalog = useSyncExternalStore(fn => store.subscribe(fn), () => store.getSnapshot())
  const providers = catalog.value?.groups ?? []
  const provider = r.route?.provider
  const models = providers.find(p => p.id === provider)?.models ?? []
  const selected = models.find(m => m.id === r.route?.model)
  const [rate, update] = useState<{ provider: string; model: string; quote?: Quote }>()
  const quote = rate && rate.provider === provider && rate.model === selected?.id ? rate.quote : undefined
  const [error, fail] = useState(false)
  useEffect(() => {
    if (!store.getSnapshot().value) void directory.readCatalog().catch(() => fail(true))
  }, [directory, store])
  useEffect(() => {
    let live = true
    const model = selected?.id
    fail(false)
    if (provider && model)
      void post<{ quote?: Quote }>({ action: 'quote', provider, model }).then(
        ({quote}) => { if (live) update({provider, model, quote}) },
        () => { if (live) fail(true) }
      )
    return () => { live = false }
  }, [provider, selected?.id])
  return (
    <>
        <strong>{r.name} · {r.route ? [r.route.provider, r.route.model, r.route.reasoningEffort].filter(Boolean).join(' / ') : t('host')}</strong>
        <small>{t('synced')}</small>

        <label>
          <input type="checkbox" checked={!!r.allowPool} onChange={e=>set({...r,allowPool:e.target.checked || undefined})}/>
          {t('allowPool')}
        </label>
      {quote && (
        <small>
          {t('rate')} ${Number(quote.input.toPrecision(5))} / ${Number(quote.output.toPrecision(5))}
          {quote.stale && t('staleRate')}
        </small>
      )}
      {error && <p role="alert">{t('routeError')}</p>}
      <label>
        <input type="checkbox" checked={r.review} onChange={e => {
          const other = previousMode.current
          previousMode.current = { custom, tools: r.tools }
          customize(other?.custom ?? false)
          set({ ...r, review: e.target.checked, tools: other?.tools ?? [] })
        }}/>
        {t('readOnly')}
      </label>
      <small>{t('toolHint')}</small>
      <div className="oc-tool-search">
        <input type="search" aria-label={t('findTool')} placeholder={t('findTool')} value={search} onChange={e => filter(e.target.value)}/>
        <Button onClick={() => refresh(retry + 1)}>{t('refresh')}</Button>
      </div>
      {failed && <small role="alert">{t('unavailable')}</small>}
      {!options && !failed && <small role="status">{t('loading')}</small>}
      {options && <>
        {!r.review && <fieldset className="oc-surfaces"><legend>{t('surfaces')}</legend>
          {surfaces.map(id => {
            const names = tools.filter(n => toolSurface(n) === id)
            const locked = r.blocked?.includes(id)
            return <label key={id} title={names.join('\n') || t('unavailable')}>
              <input type="checkbox" checked={!locked} onChange={() => set({ ...r,
                blocked: locked ? r.blocked?.filter(x => x !== id) : [...r.blocked ?? [], id] })}/>
              {t(id)} · {names.filter(n => !locked && (!custom || r.tools.includes(n))).length}
            </label>
          })}
          <small>{t('surfaceHelp')}</small>
        </fieldset>}
        {choices('tools', tools, custom ? r.tools : tools, !custom)}
        {missingTools && <small role="alert">{t('needTool')}</small>}
        {!r.review && !!packs.length && <fieldset className="oc-surfaces"><legend>{t('actionPacks')}</legend>
          {packs.map(({ id, keys }) => {
            const count = keys.filter(k => active.includes(k)).length
            const enabled = count === keys.length
            const title = id === 'media' ? t('mediaPack') : id === 'web' ? t('webPack') : id.slice('skill/'.length)
            return <label key={id} title={keys.join('\n')}>
              <input type="checkbox" checked={enabled} ref={node => { if (node) node.indeterminate = count > 0 && !enabled }}
                disabled={!enabled && active.length + keys.length - count > limits.calls}
                onChange={() => set({ ...r, calls: enabled ? active.filter(k => !keys.includes(k)) : [...new Set([...active, ...keys])] })}/>
              {title} · {count}/{keys.length}
            </label>
          })}
        </fieldset>}
        {!r.review && choices('calls', calls, active, r.calls === undefined)}
        {!r.review && choices('skills', skills, r.skills, false)}
      </>}
      <div className="oc-limits">
        {(['parallel', 'steps', 'tokens', 'cost'] as const).map((k) => (
          <label key={k}>
            {t(k)}
            <input
              type="number"
              step={k === 'cost' ? 'any' : 1}
              min={k === 'steps' || k === 'parallel' ? 1 : 0}
              max={limits[k]}
              value={r[k]}
              onChange={(e) => set({ ...r, [k]: Number(e.target.value) })}
            />
          </label>
        ))}
      </div>
      <p>{t('cap')}</p>
      <Button
        primary
        disabled={custom && (!r.tools.length || !options)}
        onClick={() => save('profile', { previous: original, value: { ...r, calls: r.calls ?? (custom && !r.review ? active : undefined) } })}
      >
        {t('save')}
      </Button>
    </>
  )
}

function NoteForm({
  t,
  note,
  job,
  skill,
  board,
  save,
}: Pick<Form, 't' | 'save' | 'board'> & { note?: Note; job?: Job; skill: boolean }) {
  const [title, rename] = useState(note?.title ?? job?.title ?? '')
  const [body, write] = useState(note?.body ?? job?.result ?? '')
  const [id, pick] = useState(board.spaces[0]?.id)
  const space = board.spaces.find((w) => w.id === id)
  const [problem, warn] = useState(false)
  const record = {
    workspace: space?.id,
    root: space?.root,
    previous: note,
    id: note?.id,
    job: job?.id,
    skill,
    title,
    body,
  }
  function download() {
    const data = '---\nname: ov-' + note!.id + '\ndescription: ' + JSON.stringify(title) + '\n---\n\n' + body + '\n'
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([data], { type: 'text/markdown' }))
    a.download = 'SKILL.md'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
  }
  return (
    <>
      <label>
        {t('subject')}
        <input maxLength={limits.title} value={title} onChange={(e) => rename(e.target.value)} />
      </label>
      {!note && !job && (
        <label>
          {t('space')}
          <select value={id} onChange={(e) => pick(e.target.value)}>
            {board.spaces.map((w) => (
              <option key={w.id} value={w.id}>
                {w.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {skill && (
        <label>
          {t('importSkill')}
          <input
            type="file"
            accept=".md"
            onChange={async (e) => {
              const file = e.target.files?.[0]
              if (!file) return
              try {
                const data = file.size <= limits.result * 4 ? await file.text() : ''
                if (!data.trim() || data.length > limits.result || data.includes('\0')) throw Error()
                const name = data.match(/^name:\s*(.+)$/m)?.[1]
                if (!title) rename((name || file.name).slice(0, limits.title))
                write(data)
                warn(false)
              } catch {
                warn(true)
              }
            }}
          />
        </label>
      )}
      {problem && <span role="alert">{t('invalid')}</span>}
      <textarea rows={9} maxLength={limits.result} value={body} onChange={(e) => write(e.target.value)} />
      <p>{t('noteHelp')}</p>
      <div className="ou-line">
        <Button primary onClick={() => save('note', { ...record, active: true })}>
          {t('approve')}
        </Button>
        <Button onClick={() => save('note', { ...record, active: false })}>
          {t(note?.active ? 'disable' : 'planning')}
        </Button>
        {skill && note && <Button onClick={download}>{t('next')}</Button>}
      </div>
    </>
  )
}

export function DueNotice({ t, open }: { t: CollabText; open(): void }) {
  const [due, set] = useState('')
  const mute = useRef('')
  useEffect(() => {
    let live = true
    const check = async () => {
      try {
        const { key } = await post<{ key: string }>({ action: 'due' })
        if (live) set(key === mute.current ? '' : key)
      } catch {
        if (live) set('')
      }
    }
    void check()
    const timer = setInterval(check, 30_000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [])
  if (!due) return null
  const dismiss = () => {
    mute.current = due
    set('')
  }
  return (
    <aside className="ou-page oc-notice" role="status">
      <style>{shared + css}</style>
      <button
        className="ou-link"
        onClick={() => {
          dismiss()
          open()
        }}
      >
        {t('due')}
      </button>
      <button className="ou-btn" onClick={dismiss}>
        ×
      </button>
    </aside>
  )
}
