import { useEffect, useRef, useState } from 'react'
import {
  gitPath,
  feature,
  commitLimit,
  pageSize,
  previewLimit,
  type Phase,
  type Query,
  type Status,
  type History,
  type Preview,
} from './contracts.ts'
import { gitLocales, type Text, type TextKey } from './locales.ts'
import styles from './git.css'

export interface GitClient {
  slots: {
    inject(name: string, register: () => unknown): unknown
    register(row: object, component: typeof GitButton): unknown
  }
  effect(register: () => () => void): void
  locale: { register(name: string, locales: typeof gitLocales): () => void; bind(name: string): Text }
}
type Props = { sessionId: string; t: Text; target?: { sessionId: string; source: { kind: string } }; form?: string }
type Command = Omit<Query, 'sessionId' | 'repo' | 'version'>
type Tab = 'changes' | 'history' | 'branches'

async function api<T>(body: Query | { action: 'state' }, signal: AbortSignal): Promise<T> {
  const res = await fetch(gitPath, {
    method: 'POST',
    signal,
    cache: 'no-store',
    redirect: 'error',
    headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const result = await res.json()
  if (!res.ok) throw Error(result.issue)
  return result
}
function failure(error: unknown): TextKey {
  return error instanceof Error && Object.hasOwn(gitLocales.en, error.message)
    ? (error.message as TextKey)
    : 'command-failed'
}
function GitButton({ sessionId, target, t }: Props) {
  const [phase, setPhase] = useState<Phase>('waiting')
  const [open, setOpen] = useState(false)
  useEffect(() => {
    const stop = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function check() {
      try {
        const { phase } = await api<{ phase: Phase }>({ action: 'state' }, stop.signal)
        if (stop.signal.aborted) return
        setPhase(phase)
        if (phase === 'waiting' || phase === 'loading') timer = setTimeout(check, 900)
      } catch {
        if (!stop.signal.aborted) setPhase('error')
      }
    }
    void check()
    return () => {
      stop.abort()
      clearTimeout(timer)
    }
  }, [])
  const id = target?.sessionId ?? sessionId
  if (!id || (target && target.source.kind !== 'local')) return null
  return (
    <>
      <style>{styles}</style>
      <button
        className="ovg-open"
        type="button"
        data-ov-git={phase}
        onClick={() => setOpen(true)}
        title={t(phase)}
        aria-haspopup="dialog"
      >
        <svg
          width="16"
          height="16"
          viewBox="0 0 16 16"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.3"
          aria-hidden="true"
        >
          <path d="M4 5v6m0-1c0-4 8 0 8-5" />
          {[
            [4, 3],
            [12, 3],
            [4, 13],
          ].map(([x, y]) => (
            <circle key={x + '-' + y} cx={x} cy={y} r="1.8" />
          ))}
        </svg>
        {t('git')}
        {phase !== 'active' ? ' ·' : ''}
      </button>
      {open && <Panel key={id} phase={phase} sessionId={id} t={t} close={() => setOpen(false)} />}
    </>
  )
}

function Panel({ phase, sessionId, t, close }: Props & { phase: Phase; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [repo, setRepo] = useState(0)
  const [repositories, setRepositories] = useState<string[]>([])
  const [status, setStatus] = useState<Status>()
  const [tab, setTab] = useState<Tab>('changes')
  const [error, setError] = useState<TextKey>()
  const [history, setHistory] = useState<History[]>([])
  const [offset, setOffset] = useState(0)
  const [limit, setLimit] = useState(pageSize)
  const [branches, setBranches] = useState<string[]>([])
  const [diff, setDiff] = useState<{ title: string; patch: string }>()
  const [preview, setPreview] = useState<Preview>()
  const [confirm, setConfirm] = useState<{ text: TextKey; cmd: Command }>()
  const [message, setMessage] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const task = useRef<AbortController | null>(null)
  const staged = status?.changes.filter((c) => c.index !== '.') ?? []
  const work = status?.changes.filter((c) => c.work !== '.') ?? []

  const call = <T,>(cmd: Command, signal: AbortSignal) =>
    api<T>({ ...cmd, sessionId, repo, version: status?.version }, signal)
  const clear = () => {
    setConfirm(undefined)
    setDiff(undefined)
    setPreview(undefined)
    setError(undefined)
  }
  async function run(cmd: Command, view: Tab = tab, skip = 0) {
    if (task.current) return
    const op = (task.current = new AbortController())
    const signal = op.signal
    setBusy(true)
    clear()
    try {
      if (cmd.action === 'diff') {
        const patch = await call<string>(cmd, signal)
        setDiff({ title: cmd.path!, patch })
        return
      }
      if (cmd.action === 'preview') {
        setPreview(await call<Preview>(cmd, signal))
        return
      }
      if (cmd.action === 'generate') {
        setMessage(await call<string>(cmd, signal))
        return
      }
      if (cmd.action !== 'status') {
        await call(cmd, signal)
        if (cmd.action === 'commit') setMessage('')
        if (cmd.action === 'create') setName('')
      }
      if (!repositories.length) setRepositories(await call<string[]>({ action: 'repositories' }, signal))
      const current = await call<Status>({ action: 'status' }, signal)
      signal.throwIfAborted()
      setStatus(current)
      setRepositories(current.repositories)
      setTab(view)
      if (view === 'history') {
        setHistory([])
        setOffset(skip)
        if (current.head !== '(initial)') setHistory(await call<History[]>({ action: 'history', offset: skip }, signal))
      }
      if (view === 'branches') {
        setBranches([])
        setBranches(await call<string[]>({ action: 'branches' }, signal))
      }
    } catch (e) {
      if (!signal.aborted) setError(failure(e))
    } finally {
      if (task.current === op) {
        task.current = null
        setBusy(false)
      }
    }
  }
  useEffect(() => {
    const view = dialog.current!
    view.showModal()
    return () => view.close()
  }, [])
  useEffect(() => {
    if (phase === 'active') void run({ action: 'status' }, 'changes')
    return () => {
      task.current?.abort()
      task.current = null
    }
  }, [repo, phase])
  useEffect(() => {
    if (!status || busy || error || confirm || preview || diff || tab !== 'changes') return
    const stop = new AbortController()
    async function listen() {
      while (!stop.signal.aborted) {
        const event = await call<string>({ action: 'wait' }, stop.signal)
        if (stop.signal.aborted || event === 'unsupported') return
        if (event === 'dirty') {
          void run({ action: 'status' })
          return
        }
      }
    }
    void listen().catch(() => {})
    return () => stop.abort()
  }, [status, busy, error, confirm, preview, diff, tab])
  const refresh = (view: Tab = tab, skip = 0) => void run({ action: 'status' }, view, skip)
  const ask = (text: TextKey, cmd: Command) => {
    clear()
    setConfirm({ text, cmd })
  }
  const fileList = (index: boolean) => {
    const rows = index ? staged : work
    const action = index ? 'unstage' : 'stage'
    return (
      rows.length > 0 && (
        <section>
          <h4>
            {t(index ? 'staged' : 'work')} · {rows.length}
          </h4>
          {rows.slice(0, limit).map((row) => (
            <div key={row.path} className="ovg-line">
              <code>{index ? row.index : row.work}</code>
              <button
                className="ovg-path"
                title={row.path}
                onClick={() => void run({ action: 'diff', path: row.path, index })}
              >
                {row.old && row.old + ' → '}
                {row.path}
              </button>
              <button data-action={action} onClick={() => void run({ action, path: row.path })}>
                {t(action)}
              </button>
            </div>
          ))}
          {rows.length > limit && <button onClick={() => setLimit(limit + pageSize)}>{t('more')}</button>}
        </section>
      )
    )
  }
  return (
    <dialog
      ref={dialog}
      className="ovg"
      aria-label={t('git')}
      onCancel={(e) => {
        e.preventDefault()
        if (confirm || preview || diff) clear()
        else if (!busy) close()
      }}
    >
      <header className="ovg-line">
        <strong>{t('git')}</strong>
        {repositories.length > 1 && (
          <select
            disabled={busy}
            aria-label={t('select')}
            value={repo}
            onChange={(e) => {
              setStatus(undefined)
              clear()
              setRepo(Number(e.target.value))
              setMessage('')
              setName('')
              setLimit(pageSize)
            }}
          >
            {repositories.map((path, i) => (
              <option value={i} key={path}>
                {path}
              </option>
            ))}
          </select>
        )}
        <span className="ovg-fill" />
        <button disabled={busy || phase !== 'active'} onClick={() => refresh()}>
          {t('refresh')}
        </button>
        <button disabled={busy} onClick={close} aria-label={t('close')}>
          ×
        </button>
      </header>
      {phase !== 'active' && <p role="status">{t(phase)}</p>}
      {busy && <progress aria-label={t('loading')} />}
      {error && <p role="alert">{t(error)}</p>}
      {status && (
        <fieldset disabled={busy}>
          <div className="ovg-path" title={status.root}>
            {status.root}
          </div>
          <div className="ovg-line ovg-info">
            <strong>{status.branch}</strong>
            <span className="ovg-path">{status.upstream ?? t('no-upstream')}</span>
            <button disabled={!status.upstream} onClick={() => ask('confirmPull', { action: 'pull' })}>
              ↓ {t('pull')} {status.behind}
            </button>
            <button disabled={!status.upstream} onClick={() => ask('confirmPush', { action: 'push' })}>
              ↑ {t('push')} {status.ahead}
            </button>
          </div>
          {confirm ? (
            <section>
              <strong>{t(confirm.text)}</strong>
              {confirm.cmd.text && <pre>{confirm.cmd.text}</pre>}
              <footer>
                <button onClick={clear}>{t('cancel')}</button>
                <button data-action="confirm" className="ovg-primary" onClick={() => void run(confirm.cmd)}>
                  {t('confirm')}
                </button>
              </footer>
            </section>
          ) : preview || diff ? (
            <section>
              <strong>{preview ? t('send') + ' ' + preview.model : diff!.title}</strong>
              <pre>{(preview ?? diff)!.patch.slice(0, previewLimit) || t('empty')}</pre>
              {(preview?.truncated || (diff?.patch.length ?? 0) > previewLimit) && <p>{t('truncated')}</p>}
              <footer>
                <button onClick={clear}>{t('close')}</button>
                {preview && (
                  <button
                    className="ovg-primary"
                    onClick={() => void run({ action: 'generate', digest: preview.digest })}
                  >
                    {t('generate')}
                  </button>
                )}
              </footer>
            </section>
          ) : (
            <>
              <nav>
                {(['changes', 'history', 'branches'] as const).map((id) => (
                  <button
                    key={id}
                    data-action={id}
                    aria-pressed={tab === id}
                    onClick={() => {
                      setLimit(pageSize)
                      refresh(id)
                    }}
                  >
                    {t(id)}
                    {id === 'changes' ? ' · ' + status.changes.length : ''}
                  </button>
                ))}
              </nav>
              {tab === 'changes' && (
                <>
                  <div className="ovg-scroll">
                    {fileList(true)}
                    {fileList(false)}
                    {!status.changes.length && <p>{t('clean')}</p>}
                  </div>
                  <textarea
                    maxLength={commitLimit}
                    placeholder={t('message')}
                    aria-label={t('message')}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                  />
                  <footer>
                    <button
                      disabled={!staged.length || !status.model}
                      title={status.model ?? t('no-model')}
                      onClick={() => void run({ action: 'preview' })}
                    >
                      {t('preview')}
                    </button>
                    <button
                      data-action="commit"
                      className="ovg-primary"
                      disabled={!staged.length || !message.trim()}
                      onClick={() => ask('confirmCommit', { action: 'commit', text: message })}
                    >
                      {t('commit')} · {staged.length}
                    </button>
                  </footer>
                </>
              )}
              {tab === 'history' && (
                <>
                  <div className="ovg-scroll">
                    {!history.length && <p>{t('no-history')}</p>}
                    {history.map((h) => (
                      <div key={h.id} className="ovg-line">
                        <code title={h.id}>{h.id.slice(0, 8)}</code>
                        <span title={h.subject} className="ovg-path">
                          {h.subject}
                        </span>
                        <small title={h.author}>{h.author}</small>
                        <time>{h.date.slice(0, 10)}</time>
                      </div>
                    ))}
                  </div>
                  <footer>
                    <button disabled={!offset} onClick={() => refresh(tab, offset - pageSize)}>
                      {t('previous')}
                    </button>
                    <button disabled={history.length < pageSize} onClick={() => refresh(tab, offset + pageSize)}>
                      {t('next')}
                    </button>
                  </footer>
                </>
              )}
              {tab === 'branches' && (
                <>
                  <div className="ovg-line">
                    <input
                      value={name}
                      aria-label={t('newBranch')}
                      placeholder={t('newBranch')}
                      onChange={(e) => setName(e.target.value)}
                    />
                    <button
                      disabled={!name.trim()}
                      onClick={() => ask('confirmSwitch', { action: 'create', text: name.trim() })}
                    >
                      {t('create')}
                    </button>
                  </div>
                  <div className="ovg-scroll">
                    {branches.slice(0, limit).map((branch) => (
                      <div className="ovg-line" key={branch}>
                        <span className="ovg-path">{branch}</span>
                        {branch === status.branch ? (
                          <small>{t('current')}</small>
                        ) : (
                          <button onClick={() => ask('confirmSwitch', { action: 'switch', text: branch })}>
                            {t('switch')}
                          </button>
                        )}
                      </div>
                    ))}
                    {branches.length > limit && <button onClick={() => setLimit(limit + pageSize)}>{t('more')}</button>}
                  </div>
                </>
              )}
            </>
          )}
        </fieldset>
      )}
    </dialog>
  )
}
export function mountGit(ctx: GitClient) {
  ctx.effect(() => ctx.locale.register(feature, gitLocales))
  const t = ctx.locale.bind(feature)
  for (const name of ['conversation.session.panel.environment.row', 'forge.changes.toolbar']) {
    ctx.slots.inject(name, () => ctx.slots.register({ name, id: feature, order: 31, inject: () => ({ t }) }, GitButton))
  }
}
