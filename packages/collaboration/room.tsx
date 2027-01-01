import { useState, useRef, useEffect, type ReactNode } from 'react'
import { canAssign, canRunRoom, isBotRole, roster, limits, type Role, type View } from './contracts.ts'
import { caps, type ChatView, type Memo, type Preference } from './team-types.ts'
import type { CollabText, Key } from './locales.ts'

type Body = Record<string, unknown>
interface Props {
  board: View
  t: CollabText
  roomId: string
  selectRoom: (id: string) => void
  title: (id: string) => string
  roleName: (r: Role) => string
  crewId?: string
  showJob: (id: string) => void
  command: (body: Body) => Promise<boolean>
  summary: (body: Body) => Promise<string | undefined>
  confirm: (label: Key, detail: ReactNode, body: Body) => void
}
const stamp = (n: number) => new Date(n).toLocaleString()
const toggle = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((v) => v !== id) : [...ids, id])
function Setup({ p, close, room }: { p: Props; close: () => void; room?: ChatView }) {
  const { board: b, t, command } = p
  const locked = !!room?.active && !['done', 'cancelled'].includes(room.active.state)
  const crewId = room?.crewId ?? p.crewId
  const ids = crewId ? roster(b.directory, crewId) : []
  const candidates = b.roles.filter(r => crewId ? ids.includes(r.id) : !isBotRole(r.id))
  const bots = candidates.filter(r => r.route)
  const spaces = b.spaces.filter(s => !crewId || ids.every(id => canAssign(b,id,s.id,s.root)))
  const crew = b.directory?.groups.find(g => g.id === crewId) ?? b.directory?.bots.find(x => x.id === crewId)
  const [name, setName] = useState(room?.title ?? crew?.name ?? '')
  const [pinned, pin] = useState(room?.pinned ?? false)
  const [tags, tag] = useState(room?.tags?.join(', ') ?? '')
  const [members, setMembers] = useState(room?.members ?? ids)
  const [workers, setWorkers] = useState<string[]>(room?.workers ?? [])
  const [targets, setTargets] = useState(room?.targets.map((t) => t.id) ?? spaces.slice(0, 1).map((x) => x.id))
  const [preference, pref] = useState<Preference>(room?.preference ?? 'balanced')
  const [automatic, auto] = useState(room?.automatic ?? false)
  const [memory, remember] = useState(room?.memory ?? true)
  const [rounds, bound] = useState(room?.rounds ?? 8)
  const [assignments, limit] = useState(room?.assignments ?? 12)
  const [order, rank] = useState(room?.pool ?? [])
  const title =
    name.trim() ||
    bots
      .filter((b) => members.includes(b.id))
      .map(p.roleName)
      .join(' · ')
      .slice(0, limits.title)
  const submit = async () => {
    if (
      await command({
        op: room ? 'update' : 'create',
        crewId,
        room: room?.id,
        revision: room?.revision,
        title,
        pinned,
        tags: tags
          .split(/[,，]/)
          .map((x) => x.trim())
          .filter(Boolean),
        members,
        workers,
        targets: spaces.filter((s) => targets.includes(s.id)).map(({ id, root }) => ({ id, root })),
        preference,
        automatic,
        memory,
        rounds,
        assignments,
        pool: order,
      })
    )
      close()
  }
  const choices = (
    key: Key,
    items: { id: string; name: string }[],
    ids: string[],
    set: (ids: string[]) => void,
    locked = false
  ) => (
    <section>
      <strong>{t(key)}</strong>
      <div className="oc-options">
        {items.map((x) => (
          <label key={x.id}>
            <input
              type="checkbox"
              checked={ids.includes(x.id)}
              disabled={locked}
              onChange={() => set(toggle(ids, x.id))}
            />
            {x.name}
          </label>
        ))}
      </div>
    </section>
  )
  return (
    <div className="oc-stack oc-box">
      <div className="ou-line">
        <strong className="oc-title">{t(room ? 'privateRoom' : 'newRoom')}</strong>
        <button className="ou-btn" onClick={close}>
          {t('cancel')}
        </button>
      </div>
      <label>
        {t('chatName')}{' '}
        <input value={name} placeholder={title} maxLength={limits.title} onChange={(e) => setName(e.target.value)} />
      </label>
      <div className="ou-line">
        <input
          className="oc-title"
          aria-label={t('tags')}
          placeholder={t('tags')}
          value={tags}
          onChange={(e) => tag(e.target.value)}
        />
        <label>
          <input type="checkbox" checked={pinned} onChange={() => pin(!pinned)} />
          {t('pinned')}
        </label>
      </div>
      {choices(
        'members',
        bots.map((b) => ({ id: b.id, name: p.roleName(b) + ' · ' + b.route!.model })),
        members,
        setMembers,
        !!crewId
      )}
      {(room || members.length > 1) && <small>{t('shareHistory')}</small>}
      {choices(
        'targets',
        spaces.map((w) => ({ id: w.id, name: w.title })),
        targets,
        setTargets,
        !!room
      )}
      {choices(
        'workers',
        candidates.map((r) => ({ id: r.id, name: p.roleName(r) + ' · ' + (r.route?.model ?? t('assistant')) })),
        workers,
        setWorkers
      )}
      {choices(
        'pool',
        bots.map((r) => ({ id: r.id, name: p.roleName(r) + ' · ' + r.route!.model })),
        order,
        rank
      )}
      <small>
        {t('poolHelp')} {order.map((id) => bots.find((b) => b.id === id)?.route?.model).join(' → ')}
      </small>
      <div className="ou-line">
        <label>
          {t('preference')}{' '}
          <select value={preference} onChange={(e) => pref(e.target.value as Preference)}>
            {(['economy', 'balanced', 'quality'] as const).map((k) => (
              <option key={k} value={k}>
                {t(k)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t('rounds')}{' '}
          <input
            type="number"
            min={1}
            max={caps.rounds}
            value={rounds || ''}
            onChange={(e) => bound(+e.target.value)}
          />
        </label>
        <label>
          {t('assignments')}{' '}
          <input
            type="number"
            min={1}
            max={caps.assignments}
            value={assignments || ''}
            onChange={(e) => limit(+e.target.value)}
          />
        </label>
      </div>
      {b.memoryInstalled && <label>
        <input type="checkbox" checked={memory} onChange={() => remember(!memory)} /> {t('useMemory')}
      </label>}
      <label>
        <input type="checkbox" checked={automatic} onChange={() => auto(!automatic)} /> {t('automatic')}
      </label>
      <small>{t(automatic && !workers.length ? 'needWorker' : 'automaticHelp')}</small>
      {room && (
        <section>
          <strong>{t('sources')}</strong>
          <div className="oc-options">
            {(['github', 'feishu', 'web'] as const).map((channel) => (
              <label key={channel}>
                <input
                  type="checkbox"
                  checked={room.channels.includes(channel)}
                  onChange={(e) => {
                    const body = {
                      op: 'source',
                      channel,
                      room: room.id,
                      revision: room.revision,
                      enable: e.target.checked,
                    }
                    if (body.enable)
                      p.confirm(
                        'approve',
                        t('sourceWarning') + ' ' + t(channel === 'github' ? 'githubRead' : channel),
                        body
                      )
                    else void command(body)
                  }}
                />
                {t(channel === 'github' ? 'githubRead' : channel)}
              </label>
            ))}
          </div>
        </section>
      )}
      <div className="ou-line">
        <button
          className="ou-btn oc-primary"
          disabled={
            locked ||
            (!!crewId && (!members.length || !canRunRoom(b,{crewId, members, workers, pool: order,
              targets: spaces.filter(s=>targets.includes(s.id))}) || targets.some(id=>!spaces.some(w=>w.id===id)))) ||
            !title ||
            !members.length ||
            !targets.length ||
            !rounds ||
            !assignments ||
            (automatic && !workers.length)
          }
          onClick={submit}
        >
          {t('save')}
        </button>
        {room && (
          <button
            className="ou-btn"
            disabled={locked}
            onClick={() =>
              p.confirm('clearChat', t('clearChatHelp'), { op: 'clear', room: room.id, revision: room.revision })
            }
          >
            {t('clearChat')}
          </button>
        )}
        {room && (
          <button
            className="ou-btn"
            disabled={locked}
            onClick={() =>
              p.confirm('remove', t('eraseRoom'), { op: 'remove', room: room.id, revision: room.revision })
            }
          >
            {t('remove')}
          </button>
        )}
      </div>
    </div>
  )
}

export function Rooms(p: Props) {
  const { board: b, t, selectRoom } = p
  const rows = (b.bots?.rooms ?? []).filter(room => !p.crewId || room.crewId === p.crewId)
  const r = rows.find((r) => r.id === p.roomId) ?? rows[0]
  const [newRoom, set] = useState(!!p.crewId && !rows.length)
  const [search, query] = useState('')
  const ids = p.crewId ? roster(b.directory, p.crewId) : []
  const members = b.roles.filter(r => ids.includes(r.id))
  const missing = members.filter(r => !r.route)
  const ready = !!ids.length && b.spaces.some(s => ids.every(id => canAssign(b,id,s.id,s.root)))
  const name = b.directory?.groups.find(g => g.id === p.crewId)?.name ?? b.directory?.bots.find(x => x.id === p.crewId)?.name
  if (!p.crewId && !rows.length) return <p className="oc-empty">{t('startRoom')}</p>
  return (
    <div className="oc-rooms">
      <aside className="oc-stack">
        {name && <strong>{name}</strong>}
        {p.crewId && <button className="ou-btn oc-primary" disabled={newRoom || !ready} onClick={() => set(true)}>
          {t('newRoom')}
        </button>}
        {!!rows.length && (
          <input type="search" placeholder={t('findChat')} value={search} onChange={(e) => query(e.target.value)} />
        )}
        <div>
          {rows
            .filter((x) =>
              [x.title, ...(x.tags ?? []), ...x.messages.map((m) => m.body)].some((v) =>
                v.toLowerCase().includes(search.toLowerCase())
              )
            )
            .sort(
              (a, b) =>
                Number(!!b.pinned) - Number(!!a.pinned) ||
                (b.messages.at(-1)?.time ?? b.created) - (a.messages.at(-1)?.time ?? a.created)
            )
            .map((x) => (
              <button
                key={x.id}
                className="oc-row"
                aria-expanded={!newRoom && r?.id === x.id}
                onClick={() => {
                  set(false)
                  selectRoom(x.id)
                  if (x.unread) void p.command({ op: 'read', room: x.id })
                }}
              >
                <span className="oc-title">
                  {x.pinned ? '↑ ' : ''}
                  {x.title}
                  <small>
                    {x.tags?.length ? x.tags.join(' · ') + ' · ' : ''}
                    {t(x.members.length > 1 ? 'crew' : 'direct')} · {t(x.active?.state ?? 'idle')}{' '}
                    {x.unread && ' · ' + t('fresh')}
                  </small>
                </span>
              </button>
            ))}
        </div>
      </aside>
      {newRoom && ready ? (
        <Setup key={p.crewId} p={p} close={() => set(false)} />
      ) : r ? (
        <Conversation key={r.id} {...{ p, r }} />
      ) : (
        <div className="oc-empty">
          <strong>{t(ready ? 'newRoom' : 'rosterUnavailable')}</strong>
          {ready ? <p>{t('automaticHelp')}</p> : !!members.length && (
            <p>{t(missing.length ? 'missingModel' : 'sharedWorkspace')} · {(missing.length ? missing : members).map(r => r.name).join(', ')}</p>
          )}
        </div>
      )}
    </div>
  )
}
function PrivateNotes({ p, r, b }: { p: Props; r: ChatView; b: Role }) {
  const [text, edit] = useState(r.personal?.text ?? '')
  return (
    <details className="oc-box">
      <summary>
        {p.t('preferences')} · {b.name} · {b.route?.model}
      </summary>
      <small>{p.t('preferencesHelp')}</small>
      <textarea maxLength={caps.snippet} value={text} onChange={(e) => edit(e.target.value)} />
      <button
        className="ou-btn"
        disabled={text === (r.personal?.text ?? '')}
        onClick={() =>
          p.command({
            op: 'personal',
            room: r.id,
            revision: r.revision,
            actor: b.id,
            route: b.route,
            previous: r.personal?.id,
            text,
          })
        }
      >
        {p.t('save')}
      </button>
    </details>
  )
}
function Conversation({ p, r }: { p: Props; r: ChatView }) {
  const { board: b, t, command, showJob, confirm } = p
  const [page, go] = useState<'chat' | 'timer' | 'localMemory' | 'privateRoom'>('chat')
  const allowed = canRunRoom(b, r)
  const [previousTask, attach] = useState('')
  const followups = b.jobs.filter(
    (j) =>
      r.automatic &&
      j.room === r.id &&
      j.status === 'done' &&
      !j.archived &&
      !j.merged &&
      j.policy &&
      j.session &&
      j.roleId &&
      r.workers.includes(j.roleId) &&
      r.messages.some((m) => m.goal === j.goal) &&
      !b.jobs.some((x) => x.parent === j.id && x.resumeAfter !== undefined && x.message)
  )
  const [actor, speak] = useState('')
  const [text, edit] = useState('')
  const [discuss, setDiscuss] = useState(false)
  const [search, query] = useState('')
  const [session, bind] = useState('')
  const [images, upload] = useState<string[]>([])
  const [imageError, showError] = useState(false)
  const [context, excerpt] = useState('')
  const [loading, wait] = useState(false)
  const [memo, setMemo] = useState<Memo>()
  const [note, write] = useState('')
  const [alarm, alert] = useState('')
  const [delay, after] = useState(60)
  const [cycle, repeat] = useState(0)
  const [speaker, brief] = useState('')
  const g = r.active
  const inCall = g?.state === 'running'
  const busy = inCall || g?.state === 'waiting'
  const canResume = g?.state === 'interrupted' || g?.state === 'blocked'
  const members = b.roles.filter((x) => r.members.includes(x.id))
  const name = (id: string) => members.find((x) => x.id === id)?.name ?? b.roles.find((x) => x.id === id)?.name ?? id
  const selected = members.find((x) => x.id === actor) ?? members.find((x) => x.id === r.members[0])
  const jobs = g?.taskIds.map((id) => b.jobs.find((j) => j.id === id)).filter((j) => !!j) ?? []
  const total = jobs.reduce(
    (sum, j) => ({
      cost: sum.cost + (j.meter?.cost ?? 0),
      total: sum.total + (j.meter?.total ?? 0),
      unknown: sum.unknown + (j.meter?.unknown ?? 0),
    }),
    { cost: g?.usage.cost ?? 0, total: g?.usage.total ?? 0, unknown: g?.usage.unknown ?? 0 }
  )
  const call = (op: string, params: Body = {}) => command({ room: r.id, revision: r.revision, op, ...params })
  const end = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  useEffect(() => {
    const el = end.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [page, r.messages.at(-1)?.id, r.preview])
  const submit = async (op: string) => {
    if (!allowed) return
    if (
      await call(op, {
        previousTask: op === 'send' && followups.some((j) => j.id === previousTask) ? previousTask : undefined,
        images: op === 'send' && images.length ? images : undefined,
        actor: selected?.id,
        text,
        goal: g?.id,
        discuss,
        context: op === 'send' ? context : '',
      })
    ) {
      edit('')
      excerpt('')
      bind('')
      attach('')
      upload([])
      pinned.current = true
    }
  }
  const handoff = async (value: string) => {
    bind(value)
    excerpt('')
    const w = b.spaces.find((w) => r.targets.some((s) => s.id === w.id) && w.sessions.includes(value))
    if (w) {
      wait(true)
      excerpt((await p.summary({ workspace: w.id, root: w.root, session: value })) ?? '')
      wait(false)
    }
  }
  useEffect(() => {
    if (r.unread && page === 'chat' && !document.hidden && document.hasFocus()) void call('read')
  }, [r.unread, page, r.revision])
  const source = (id: string) => {
    go('chat')
    query('')
    requestAnimationFrame(() => document.getElementById('oc-' + id)?.scrollIntoView({ block: 'center' }))
  }
  return (
    <div className="oc-stack">
      {!allowed && <p role="status">{t('rosterUnavailable')}</p>}
      <div className="ou-line oc-bar">
        <strong className="oc-title">
          {r.title}{' '}
          <small>
            {t(r.automatic ? 'automatic' : 'manual')} · {t(r.preference)} ·{' '}
            {r.targets.map((x) => b.spaces.find((w) => w.id === x.id)?.title).join(' / ')}
          </small>
        </strong>
        <div className="oc-room-tabs">
          {(['chat', 'localMemory', 'timer', 'privateRoom'] as const).filter(k=>k!=='localMemory'||p.board.memoryInstalled).map((k) => (
            <button key={k} className="ou-btn" aria-pressed={page === k} onClick={() => go(k)}>
              {t(k)}
            </button>
          ))}
        </div>
      </div>
      {r.proposal && (
        <section className="oc-stack oc-box">
          <strong>
            {t('formTeam')} · {r.proposal.title} · {r.proposal.route.provider} / {r.proposal.route.model}
          </strong>
          {r.proposal.members.map((m) => (
            <div key={m.name}>
              <b>{m.name}</b> · {m.instruction}
            </div>
          ))}
          <small>{t('newTeamHint')}</small>
          <div className="ou-line">
            <button className="ou-btn" onClick={() => call('adopt')}>
              {t('addTeam')}
            </button>
            <button className="ou-btn" onClick={() => call('rejectTeam')}>
              {t('cancel')}
            </button>
          </div>
        </section>
      )}
      {r.suggestion && (
        <div className="ou-line oc-box">
          <span className="oc-title">
            {r.suggestion.text}
            <small>
              {t('delayMinutes')} {r.suggestion.minutes} · {t('cycle')} {r.suggestion.every} ·{' '}
              {r.suggestion.actor ? name(r.suggestion.actor) + ' · ' + t('briefing') : t('noModel')}
            </small>
          </span>
          <button className="ou-btn" onClick={() => call('alarm', { ...r.suggestion, suggestion: true })}>
            {t('approve')}
          </button>
          <button className="ou-btn" onClick={() => call('dismiss')}>
            {t('cancel')}
          </button>
        </div>
      )}
      {page === 'privateRoom' ? (
        <Setup room={r} p={p} close={() => go('chat')} />
      ) : page === 'localMemory' && p.board.memoryInstalled ? (
        <>
          {members.length === 1 && (
            <PrivateNotes
              key={JSON.stringify([members[0]?.id, members[0]?.route, r.personal?.id])}
              p={p}
              r={r}
              b={members[0]!}
            />
          )}
          {!r.memory && <small>{t('disabledMemory')}</small>}
          <textarea
            placeholder={t('noteText')}
            value={note}
            maxLength={caps.snippet}
            onChange={(e) => write(e.target.value)}
          />
          <div className="ou-line">
            <button
              className="ou-btn"
              disabled={!note.trim()}
              onClick={async () => {
                if (await call('memo', { ...memo, text: note, active: true })) {
                  setMemo(undefined)
                  write('')
                }
              }}
            >
              {t('save')}
            </button>
            {memo && (
              <button
                className="ou-btn"
                onClick={() => {
                  setMemo(undefined)
                  write('')
                }}
              >
                {t('cancel')}
              </button>
            )}
          </div>
          {(r.digests ?? []).map((d) => (
            <article className="oc-box oc-stack" key={d.id}>
              <div className="ou-line">
                <strong>{t('digest')}</strong>
                {r.messages.some((m) => m.goal === d.id) && (
                  <button className="ou-btn" onClick={() => source(r.messages.find((m) => m.goal === d.id)!.id)}>
                    {t('trail')}
                  </button>
                )}
                <button className="ou-btn" onClick={() => call('forgetDigest', { id: d.id })}>
                  {t('remove')}
                </button>
              </div>
              <pre>{d.summary}</pre>
            </article>
          ))}
          {r.notes.map((n) => (
            <article className="oc-stack oc-box" key={n.id}>
              <div className="ou-line">
                <b>{t(n.active ? 'active' : 'draft')}</b>
                <small>{stamp(n.updated)}</small>
                {r.messages.find((m) => m.goal === n.source) && (
                  <button className="ou-btn" onClick={() => source(r.messages.find((m) => m.goal === n.source)!.id)}>
                    {t('trail')}
                  </button>
                )}
                <button className="ou-btn" onClick={() => call('memo', { ...n, active: !n.active })}>
                  {t(n.active ? 'disable' : 'approve')}
                </button>
                <button
                  className="ou-btn"
                  onClick={() => {
                    write(n.text)
                    setMemo(n)
                  }}
                >
                  {t('edit')}
                </button>
                <button className="ou-btn" onClick={() => call('forget', { id: n.id, updated: n.updated })}>
                  {t('remove')}
                </button>
              </div>
              <pre>{n.text}</pre>
            </article>
          ))}
        </>
      ) : page === 'timer' ? (
        <>
          <textarea
            placeholder={t('noticeLine')}
            value={alarm}
            maxLength={limits.result}
            onChange={(e) => alert(e.target.value)}
          />
          <div className="ou-line">
            <label>
              {t('delayMinutes')}{' '}
              <input type="number" value={delay || ''} min={1} onChange={(e) => after(+e.target.value)} />
            </label>
            <label>
              {t('cycle')} <input type="number" value={cycle} min={0} onChange={(e) => repeat(+e.target.value)} />
            </label>
            <select value={speaker} onChange={(e) => brief(e.target.value)}>
              <option value="">{t('noModel')}</option>
              {members.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name} · {t('briefing')}
                </option>
              ))}
            </select>
            <button
              className="ou-btn"
              disabled={!alarm.trim() || !delay}
              onClick={async () => {
                if (await call('alarm', { text: alarm, minutes: delay, every: cycle, actor: speaker })) alert('')
              }}
            >
              {t('add')}
            </button>
          </div>
          {b.bots?.alarms
            .filter((a) => a.room === r.id)
            .map((a) => (
              <div key={a.id} className="ou-line oc-box">
                <span className="oc-title">
                  {a.text}
                  <small>
                    {stamp(a.due)} · {a.actor ? name(a.actor) : t('noModel')}{' '}
                    {a.every > 0 && ' · ' + a.every / caps.interval + ' min'}
                  </small>
                </span>
                <button className="ou-btn" onClick={() => call('cancelAlarm', { id: a.id })}>
                  {t('remove')}
                </button>
              </div>
            ))}
        </>
      ) : (
        <>
          <div className="oc-box oc-stack oc-conversation">
            <div className="ou-line">
              <select
                aria-label={t('assistant')}
                disabled={busy || canResume}
                value={busy || canResume ? g?.actor : selected?.id}
                onChange={(e) => speak(e.target.value)}
              >
                {members.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} · {x.route?.model}
                  </option>
                ))}
              </select>
              {!busy && !canResume && members.length > 1 && (
                <label title={t('discussHelp')}>
                  <input type="checkbox" checked={discuss} onChange={() => setDiscuss(!discuss)} /> {t('discuss')}
                </label>
              )}
              <span className="oc-title" />
              <input
                type="search"
                placeholder={t('findMessage')}
                value={search}
                onChange={(e) => query(e.target.value)}
              />
            </div>
            {g && (
              <div className="ou-line">
                <strong>{t(g.state === 'waiting' ? 'wake' : g.state)}</strong>
                <small>
                  {t('round')} {g.rounds}/{r.rounds} · {t('tasks')} {jobs.length}/{r.assignments} ·{' '}
                  {total.total.toLocaleString()} tok · {total.unknown ? t('unknown') : '$' + total.cost.toFixed(4)}
                </small>
                {g.signal && (
                  <small>
                    {t(
                      g.signal === 'turn'
                        ? 'errorTurn'
                        : ['budget', 'delivery', 'revoked', 'paused', 'noDecision'].includes(g.signal)
                          ? (g.signal as Key)
                          : 'failure'
                    )}
                  </small>
                )}
                {inCall && (
                  <button className="ou-btn" onClick={() => call('pauseReply', { goal: g.id })}>
                    {t('pauseReply')}
                  </button>
                )}
                {(busy || canResume) && (
                  <button
                    className="ou-btn"
                    onClick={() => confirm('cancelGoal', t('pauseGoal'), { op: 'stop', room: r.id, goal: g.id })}
                  >
                    {t('cancelGoal')}
                  </button>
                )}
              </div>
            )}
            {r.plan && (
              <details>
                <summary>{t('plan')}</summary>
                <pre>{r.plan}</pre>
              </details>
            )}
            {jobs.length > 0 && (
              <div className="ou-line oc-jobs">
                {jobs.map((j) => (
                  <button className="ou-btn" key={j.id} onClick={() => showJob(j.id)}>
                    {g?.stalled?.includes(j.id) && j.status === 'running' && t('stalled') + ' · '}
                    {t(j.status)} · {j.title}
                  </button>
                ))}
              </div>
            )}
            <div
              ref={end}
              className="oc-log"
              onScroll={(e) => {
                const el = e.currentTarget
                pinned.current = el.scrollTop + el.clientHeight > el.scrollHeight - 60
              }}
            >
              {!r.messages.length && <div className="oc-empty">{t('chatEmpty')}</div>}
              {r.messages
                .filter((m) => m.body.toLowerCase().includes(search.toLowerCase()))
                .map((m) => (
                  <article id={'oc-' + m.id} key={m.id} data-message={m.kind}>
                    <div className="ou-line">
                      <b>
                        {m.actor
                          ? name(m.actor)
                          : t(
                              m.kind === 'user'
                                ? 'me'
                                : m.kind === 'receipt'
                                  ? 'report'
                                  : m.kind === 'announcement'
                                    ? 'announce'
                                    : 'noticeLine'
                            )}
                      </b>
                      <small>
                        {stamp(m.time)} {m.route?.model} {m.imageCount ? t('images') + ' × ' + m.imageCount : ''}
                      </small>
                    </div>
                    {m.task ? (
                      <button className="ou-btn" onClick={() => showJob(m.task!)}>
                        {m.body}
                      </button>
                    ) : (
                      <div className="oc-text">{m.body}</div>
                    )}
                  </article>
                ))}
              {g?.state === 'running' && (
                <article role="status">
                  <strong>
                    {name(g.actor)} · {t(r.progress === 'thinking' ? 'thinking' : 'planningNow')}
                  </strong>
                  <div className="oc-text">{r.preview}</div>
                </article>
              )}
            </div>
            {!inCall && (
              <>
                {!busy && !canResume && (
                  <div className="ou-line">
                    <select
                      disabled={loading}
                      aria-label={t('attachments')}
                      value={session}
                      onChange={(e) => handoff(e.target.value)}
                    >
                      <option value="">{t('attachments')}</option>
                      {b.spaces
                        .filter((w) => r.targets.some((x) => w.id === x.id))
                        .map((w) => (
                          <optgroup key={w.id} label={w.title}>
                            {w.sessions.map((id) => (
                              <option key={id} value={id}>
                                {p.title(id)}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                    </select>
                    {followups.length > 0 && (
                      <select
                        aria-label={t('priorTask')}
                        value={previousTask}
                        onChange={(e) => attach(e.target.value)}
                      >
                        <option value="">{t('priorTask')}</option>
                        {followups.map((j) => (
                          <option key={j.id} value={j.id}>
                            {j.title} · {stamp(j.updated)}
                          </option>
                        ))}
                      </select>
                    )}
                    <label className="ou-btn">
                      {t('images')}
                      <input
                        type="file"
                        hidden
                        multiple
                        accept="image/png,image/jpeg,image/gif,image/webp"
                        onChange={async (e) => {
                          const files = Array.from(e.target.files ?? [])
                          e.target.value = ''
                          showError(false)
                          wait(true)
                          try {
                            if (files.length > caps.images || files.reduce((n, f) => n + f.size, 0) > caps.bytes)
                              throw Error()
                            upload(
                              await Promise.all(
                                files.map(
                                  (f) =>
                                    new Promise<string>((resolve, reject) => {
                                      const reader = new FileReader()
                                      reader.onload = () => resolve(String(reader.result))
                                      reader.onerror = reject
                                      reader.readAsDataURL(f)
                                    })
                                )
                              )
                            )
                          } catch {
                            showError(true)
                          } finally {
                            wait(false)
                          }
                        }}
                      />
                    </label>
                    {imageError && <span role="alert">{t('invalid')}</span>}
                    {images.map((url, i) => (
                      <button key={i} title={t('remove')} onClick={() => upload(images.filter((_, k) => k !== i))}>
                        <img src={url} width="38" height="38" alt={t('images')} />
                      </button>
                    ))}
                    <small>{session ? t('importHelp') : t('intro')}</small>
                  </div>
                )}
                {!busy && !canResume && session && (
                  <textarea
                    rows={4}
                    value={context}
                    maxLength={limits.brief}
                    onChange={(e) => excerpt(e.target.value)}
                  />
                )}
                <textarea
                  rows={3}
                  maxLength={limits.brief}
                  placeholder={t('askBot')}
                  value={text}
                  onChange={(e) => edit(e.target.value)}
                  onKeyDown={(e) => {
                    if (
                      e.key === 'Enter' &&
                      !e.nativeEvent.isComposing &&
                      (e.metaKey || e.ctrlKey) &&
                      text.trim() &&
                      !loading &&
                      !canResume
                    ) {
                      e.preventDefault()
                      void submit(busy ? 'steer' : 'send')
                    }
                  }}
                />
                <div className="ou-line">
                  <small className="oc-title">{discuss ? t('discussHelp') : t('costHint')}</small>
                  {!busy && members.length > 1 && (
                    <button className="ou-btn" disabled={!allowed || !text.trim()} onClick={() => submit('announce')}>
                      {t('announce')}
                    </button>
                  )}
                  <button
                    className="ou-btn oc-primary"
                    disabled={!allowed || !text.trim() || loading || !selected}
                    onClick={() => submit(canResume ? 'resume' : busy ? 'steer' : 'send')}
                  >
                    {t(canResume ? 'resumeGoal' : busy ? 'steer' : 'say')}
                  </button>
                </div>
              </>
            )}
          </div>
        </>
      )}
    </div>
  )
}
