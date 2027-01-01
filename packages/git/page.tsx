import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  feature,
  commitLimit,
  pageSize,
  previewLimit,
  type Phase,
  type Query,
  type Status,
  type Preview,
} from './contracts.ts'
import { gitLocales, type Text, type TextKey } from './locales.ts'
import { api, useUpdates } from './updates.ts'
import { GitGraph } from './graph.tsx'
import { Options } from './options.tsx'
import styles from './git.css'

type Target = { sessionId: string; occurrence?: { commands: { refresh?: () => void } } }
type Sidebar = { focusedTarget: (node: Element) => Target | undefined; isTargetCurrent: (target: Target) => boolean }
interface Menus {
  register(item: {
    id: string
    target: 'directory'
    order: number
    resolve(target: {
      sessionId: string
      hostId?: string
    }): { id: string; label: string; icon: { key: string }; run(): void }[]
  }): () => void
}
export interface GitClient {
  inject(names: string[], setup: (scope: GitClient) => void): unknown
  contextMenus: Menus
  sidebarRightTabs: {
    register(entry: {
      id: string
      kind: string
      title(): string
      guide: { id: string; order: number; icon: typeof ReviewIcon; title(): string; description(): string }[]
    }): () => void
    get(kind: string): { guide?: readonly unknown[] } | undefined
  }
  sidebarRight: Sidebar
  slots: {
    inject(name: string, register: () => unknown): unknown
    register(row: object, component: typeof GitButton | typeof ReviewShortcut | typeof BranchIcon): unknown
  }
  effect(register: () => () => void): void
  locale: { register(name: string, locales: typeof gitLocales): () => void; bind(name: string): Text }
}
type Props = {
  menus?: Menus
  sidebar?: Sidebar
  sessionId: string
  t: Text
  target?: { sessionId: string; source: { kind: string } }
  form?: string
}
type Command = Omit<Query, 'sessionId' | 'repo' | 'version'>
type Tab = 'changes' | 'history' | 'branches'

function failure(error: unknown): TextKey {
  return error instanceof Error && Object.hasOwn(gitLocales.en, error.message)
    ? (error.message as TextKey)
    : 'command-failed'
}
function BranchIcon() {
  return (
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
  )
}
function GitButton({ sessionId, target, form, t, sidebar, menus }: Props) {
  const anchor = useRef<HTMLButtonElement>(null)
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
  const [limited, setLimited] = useState(false)
  useEffect(() => {
    if (!menus || !id) return
    // DSH focuses the native ellipsis before resolving its shared directory menu.
    // 分支和普通目录共用菜单，只向分支行的原生更多按钮提供操作。
    return menus.register({
      id: feature + ':' + id,
      target: 'directory',
      order: 5,
      resolve(item) {
        if (
          item.sessionId !== id ||
          item.hostId ||
          !document.activeElement?.closest('[data-forge-checkout]:not([data-missing])')
        )
          return []
        return [{ id: feature, label: t('git'), icon: { key: feature }, run: () => setOpen(true) }]
      },
    })
  }, [menus, id, t])
  useUpdates(
    id,
    0,
    Boolean(menus && id && phase === 'active' && !open),
    undefined,
    (next) => setLimited(!!next.limited),
    'summary',
  )
  useUpdates(
    id,
    0,
    Boolean(id && phase === 'active' && target?.source.kind === 'local' && form === 'bar'),
    undefined,
    (next, previous) => {
      if (!anchor.current || !sidebar || (previous?.work === next.revision.work && previous.id === next.revision.id))
        return
      const tab = sidebar.focusedTarget(anchor.current)
      if (tab?.sessionId === id && sidebar.isTargetCurrent(tab)) tab.occurrence?.commands.refresh?.()
    },
  )
  if (!id || (target && target.source.kind !== 'local')) return null
  return (
    <>
      <style>{styles}</style>
      {menus && limited && <small className="ovg-limited">{t('limited')}</small>}
      {!menus && (
        <button
          ref={anchor}
          className="ovg-open"
          type="button"
          data-ov-git={phase}
          onClick={() => setOpen(true)}
          title={t(phase)}
          aria-haspopup="dialog"
        >
          <BranchIcon />
          {t('git')}
          {phase !== 'active' ? ' ·' : ''}
        </button>
      )}
      {open && <Panel key={id} phase={phase} sessionId={id} t={t} close={() => setOpen(false)} />}
    </>
  )
}

function Panel({ phase, sessionId, t, close }: Props & { phase: Phase; close(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [options, setOptions] = useState(false)
  const [repo, setRepo] = useState(0)
  const [repositories, setRepositories] = useState<string[]>([])
  const [status, setStatus] = useState<Status>()
  const [tab, setTab] = useState<Tab>('changes')
  const [error, setError] = useState<TextKey>()
  const [graphRefresh, refreshGraph] = useState(0)
  const [limit, setLimit] = useState(pageSize)
  const [branches, setBranches] = useState<string[]>([])
  const [diff, setDiff] = useState<{ title: string; patch: string; index?: boolean }>()
  const [preview, setPreview] = useState<Preview>()
  const [confirm, setConfirm] = useState<{ text: TextKey; cmd: Command }>()
  const [message, setMessage] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const task = useRef<AbortController | null>(null)
  const background = useRef(false)
  const staged = status?.changes.filter((c) => c.index !== '.') ?? []
  const work = status?.changes.filter((c) => c.work !== '.') ?? []

  const call = <T,>(cmd: Command, signal: AbortSignal, version = status?.version) =>
    api<T>({ version, ...cmd, sessionId, repo }, signal)
  const clear = () => {
    setConfirm(undefined)
    setDiff(undefined)
    setPreview(undefined)
    setError(undefined)
  }
  async function run(cmd: Command, view: Tab = tab, auto = false) {
    if (task.current) {
      if (!background.current) return
      task.current.abort()
    }
    background.current = auto
    const op = (task.current = new AbortController())
    const signal = op.signal
    if (!auto) {
      setBusy(true)
      clear()
    }
    try {
      if (cmd.action === 'diff') {
        const patch = await call<string>(cmd, signal)
        setDiff({ title: cmd.path!, patch, index: cmd.index })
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
      const current = await call<Status>({ action: 'status', force: cmd.force }, signal)
      signal.throwIfAborted()
      setStatus(current)
      setRepositories(current.repositories)
      setTab(view)
      if (auto && diff) {
        const row = current.changes.find((c) => c.path === diff.title)
        if (!row || (diff.index ? row.index : row.work) === '.' || row.work === '?') setDiff(undefined)
        else {
          const patch = await call<string>(
            { action: 'diff', path: diff.title, index: diff.index },
            signal,
            current.version,
          )
          if (!signal.aborted) setDiff((value) => (value === diff ? { ...diff, patch } : value))
        }
      }
      if (view === 'history' && cmd.force) refreshGraph((value) => value + 1)
      if (
        view === 'branches' &&
        (!auto || current.revision.id !== status?.revision.id || current.revision.refs !== status?.revision.refs)
      ) {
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
  useUpdates(
    sessionId,
    repo,
    Boolean(status && phase === 'active' && !busy && !error && !confirm && !preview && !options),
    status?.revision,
    (next, previous) => {
      if (previous?.work === next.revision.work && previous.id === next.revision.id) {
        setStatus((current) => (current ? { ...current, ...next } : current))
        return
      }
      if (tab !== 'changes' && previous?.id === next.revision.id && previous.head === next.revision.head) {
        setStatus((current) => (current ? { ...current, ...next } : current))
        return
      }
      void run({ action: 'status' }, tab, true)
    },
  )
  const refresh = (view: Tab = tab) => void run({ action: 'status' }, view)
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
      data-graph={(tab === 'history' && !options && !confirm && !preview && !diff) || undefined}
      aria-label={t('git')}
      onCancel={(e) => {
        e.preventDefault()
        if (options) setOptions(false)
        else if (confirm || preview || diff) clear()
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
        {!options && (
          <button
            data-ovg="settings"
            disabled={busy || phase !== 'active' || !!confirm || !!preview}
            onClick={() => setOptions(true)}
          >
            {t('options')}
          </button>
        )}
        {!options && (
          <button
            disabled={busy || phase !== 'active'}
            onClick={() => void run({ action: 'status', force: true }, tab)}
          >
            {t('refresh')}
          </button>
        )}
        <button disabled={busy} onClick={close} aria-label={t('close')}>
          ×
        </button>
      </header>
      {phase !== 'active' && <p role="status">{t(phase)}</p>}
      {busy && <progress aria-label={t('loading')} />}
      {error && <p role="alert">{t(error)}</p>}
      {options && <Options t={t} sessionId={sessionId} close={() => setOptions(false)} />}
      {!options && status?.partial && <p role="status">{t('partial')}</p>}
      {!options && status?.fetchFailed && <p role="status">{t('fetchFailed')}</p>}
      {!options && status && (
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
                <GitGraph key={repo} sessionId={sessionId} repo={repo} status={status} refresh={graphRefresh} t={t} />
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
  ctx.inject(['sidebarRightTabs', 'contextMenus'], mountEntries)
}
function mountEntries(ctx: GitClient) {
  ctx.effect(() => ctx.locale.register(feature, gitLocales))
  const t = ctx.locale.bind(feature)
  ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({ name: 'contextMenu.icon', key: feature }, BranchIcon))
  const env = 'conversation.session.panel.environment.row'
  ctx.slots.inject(env, () =>
    ctx.slots.register(
      { name: env, id: feature, order: 31, inject: () => ({ t, menus: ctx.contextMenus }) },
      GitButton,
    ),
  )
  const toolbar = 'forge.changes.toolbar'
  ctx.slots.inject(toolbar, function* () {
    yield ctx.slots.register(
      { name: toolbar, id: feature, order: 31, inject: () => ({ t, sidebar: ctx.sidebarRight }) },
      GitButton,
    )
    if (ctx.sidebarRightTabs.get('forge-changes')?.guide?.length) return
    const id = feature + '-review'
    const title = () => t('review')
    yield ctx.slots.register({ name: 'sidebar.right.pane.tab', key: id }, ReviewShortcut)
    yield ctx.sidebarRightTabs.register({
      id,
      kind: id,
      title,
      guide: [{ id: 'local', order: 15, title, description: () => t('reviewHint'), icon: ReviewIcon }],
    })
  })
}

function ReviewIcon({ size }: { size: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        stroke="currentColor"
        d="M8 6V4a1 1 0 0 1 1-1h10a2 2 0 0 1 2 2v10a1 1 0 0 1-1 1h-2M5 7h10a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a2 2 0 0 1 2-2Z"
      />
      <path stroke="var(--dsw-alias-state-success-primary)" d="M7 12h5m-2.5-2.5v5" />
      <path stroke="var(--dsw-alias-state-error-primary)" d="M7 17h5" />
    </svg>
  )
}

// The guide opens a page kind. Hand it straight to DSH's session resource,
// so links, pinned tabs and the Environment row all share one review.
// 开始页只能按类型打开，随即转到宿主会话资源，与环境行复用同一审查页。
function ReviewShortcut({
  sessionId,
  useTabInfo,
}: {
  sessionId: string
  useTabInfo(): {
    tab: {
      visible: boolean
      actions: { openResource(address: string, placement: { replaceTab: boolean }): void; close(): void }
    }
  }
}) {
  const { tab } = useTabInfo()
  const opened = useRef(false)
  useLayoutEffect(() => {
    if (!sessionId || !tab.visible || opened.current) return
    opened.current = true
    tab.actions.openResource('dsh-resource://forge-changes/' + encodeURIComponent(sessionId) + '/local', {
      replaceTab: true,
    })
    tab.actions.close()
  }, [sessionId, tab.visible, tab.actions])
  return null
}
