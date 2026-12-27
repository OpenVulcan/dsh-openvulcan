import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { SettingsTabs } from '../settings/tabs.tsx'
import { alias, prefix, endpoint, limits, managedName, namePattern, reservedName, same, type Protection, type Directory, type Prompt, type Scope, type Target, type Variable } from './contracts.ts'
import type { EnvText } from './locales.ts'
import styles from './page.css'

interface Chat { id: string; title?: string; displayTitle: string; running: boolean; retainedBy: { mainView?: number } }
export interface Owner {
  useSessions<T>(select: (state: { byId: Record<string, Chat> }) => T): T
}
type Props = Owner & { t: EnvText }
const scopes = ['global', 'workspace', 'session'] as const

async function send<T>(body: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(endpoint, {
    method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body), signal, cache: 'no-store', redirect: 'error',
  })
  if (!response.ok) throw new Error('Environment operation failed.')
  return response.json()
}

function Modal({ title, children, cancel }: { title: string; children: ReactNode; cancel(): void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = ref.current!
    element.showModal()
    return () => element.close()
  }, [])
  return <dialog ref={ref} aria-label={title} className="ov-env ov-env-modal" onCancel={e => { e.preventDefault(); cancel() }}>
    <strong>{title}</strong>{children}
  </dialog>
}

function ValueInput({ t, label, secret, keep, autoFocus, initial }: {
  t: EnvText; label: string; secret: boolean; keep?: boolean; autoFocus?: boolean; initial?: string
}) {
  const [visible, show] = useState(false)
  return <div className="ov-env-line">
    <input name={label} defaultValue={initial} aria-label={label === 'value' ? t('value') : label} type={secret && !visible ? 'password' : 'text'} autoComplete="new-password"
      autoFocus={autoFocus} maxLength={limits.value} spellCheck={false} placeholder={keep ? t('keep') : undefined} />
    {secret && <button type="button" onClick={() => show(!visible)}>{t(visible ? 'hide' : 'show')}</button>}
  </div>
}

function RiskTip({ t, protection }: { t: EnvText; protection: Protection }) {
  const details = [
    t('deliberate'), '', t('advice'), t(protection.streaming ? 'limited' : 'unprotected'), '',
    t('storage'), '$DSH_HOME/.credentials.yaml',
    t('spill'), ...protection.spill,
    t('history'), '$DSH_HOME/sessions/**/session[.vN].jsonl[.zstd]',
  ].join('\n')
  return <Tooltip label={details} openOnClick side="right" maxWidth={440}>
    <button className="ov-env-alert" type="button" aria-label={t('files')}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
        strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M7 2.3a1.15 1.15 0 0 1 2 0l5.65 10A1.13 1.13 0 0 1 13.66 14H2.34a1.13 1.13 0 0 1-.99-1.7Z" />
        <path d="M8 6v3.2M8 11.5v.1" />
      </svg>
    </button>
  </Tooltip>
}

function Risk({ t, protection }: { t: EnvText; protection: Protection }) {
  return <aside className="ov-env-risk" role="status">
    <strong>{t('warning')}</strong>
    <RiskTip t={t} protection={protection} />
  </aside>
}

function Injection({ t, protection, name, saved, field = 'inject' }: {
  t: EnvText; protection: Protection; name: string; saved?: boolean | undefined; field?: string
}) {
  return <div className="ov-env-inject">
    <label className="ov-env-check">
      <input type="checkbox" name={field} defaultChecked={saved}
        disabled={!protection.streaming && !saved} />
      {t('inject')}
    </label>
    {managedName(name) && <RiskTip t={t} protection={protection} />}
  </div>
}

type Edit = { protection: Protection; action: 'create' | 'save' | 'delete'; row?: Variable; at: Target; revision: string }
function Editor({ edit, t, done, cancel }: { edit: Edit; t: EnvText; done(data: Directory): void; cancel(): void }) {
  const { row, action, at, revision } = edit
  const [name, setName] = useState(row?.name ?? prefix)
  const [secret, setSecret] = useState(row?.secret ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const reserved = reservedName(name)
  const deleting = action === 'delete'
  const title = t(deleting ? 'remove' : row ? 'edit' : 'add') + ' · ' + t(at.scope)
  async function save() {
    if (busy || reserved || !form.current?.reportValidity()) return
    const entries = new FormData(form.current)
    const value = entries.get('value') || undefined
    if (!deleting && !value && !row?.secret) { setError(true); return }
    setBusy(true)
    try {
      done(await send<Directory>({ action, ...at, revision, name, secret, value, description: entries.get('description'),
        publish: entries.has('publish'), inject: entries.has('inject') }))
    } catch { setError(true); setBusy(false) }
  }
  return <Modal title={title} cancel={() => { if (!busy) cancel() }}>
    <form ref={form} onSubmit={e => e.preventDefault()} autoComplete="off">
      {deleting ? <><code>{name}</code><p>{t('confirm')}</p></> : <>
        <label>{t('name')}
          <input autoFocus required value={name} readOnly={!!row} maxLength={limits.name}
            pattern={namePattern} spellCheck={false} aria-invalid={reserved || undefined}
            onFocus={e => {
              if (!row && name === prefix) e.currentTarget.setSelectionRange(prefix.length, prefix.length)
            }}
            onChange={e => setName(e.target.value)} />
          <small>{t('format')}</small>
        </label>
        {reserved && <p role="alert">{t('reserved')}</p>}
        {name.trim() && !managedName(name.trim()) && <Risk t={t} protection={edit.protection} />}
        <label>{t('description')}<input name="description" defaultValue={row?.description} maxLength={limits.description} /></label>
        <div className="ov-env-line">
          <span>{t('value')}</span>
          <label className="ov-env-check"><input type="checkbox" checked={secret} disabled={row?.secret}
            onChange={e => setSecret(e.target.checked)} />{t('secret')}</label>
        </div>
        <ValueInput key={String(secret)} t={t} label="value" secret={secret} keep={row?.secret} initial={row?.value} />
        {!secret && name && <code>{alias(name)}</code>}
        <Injection t={t} name={name} saved={row?.inject} protection={edit.protection} />
        {at.scope === 'global' && <label className="ov-env-check"><input type="checkbox" name="publish"
          defaultChecked={!!row?.mcp} />{t('publish')}</label>}
        {at.scope === 'global' && <small>{t('mcpHint')}</small>}
      </>}
      {error && <p role="alert">{t('error')}</p>}
      <footer><button type="button" disabled={busy} onClick={cancel}>{t('cancel')}</button>
        <button type="button" disabled={busy || reserved} className="primary" onClick={save}>{t(deleting ? 'remove' : 'save')}</button>
      </footer>
    </form>
  </Modal>
}

export function EnvironmentPage({ t, useSessions }: Props) {
  const sessions = useSessions(s => s.byId)
  const current = Object.values(sessions).find(s => s.retainedBy.mainView)?.id
  const [data, setData] = useState<Directory>()
  const [scope, choose] = useState<Scope>('global')
  const [chosen, select] = useState('')
  const [query, search] = useState('')
  const [edit, open] = useState<Edit>()
  const [error, setError] = useState(false)
  const [copied, copy] = useState('')
  const [revision, reload] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    setError(false)
    send<Directory>({ action: 'list' }, controller.signal).then(setData, () => {
      if (!controller.signal.aborted) setError(true)
    })
    return () => controller.abort()
  }, [revision])
  const projects = data?.workspaces ?? []
  const active = projects.find(w => current && w.sessions.includes(current))
  const options = new Map<string, string>()
  for (const w of projects) {
    if (scope === 'workspace') options.set(w.id, w.title)
    if (scope === 'session') for (const id of w.sessions) {
      const title = sessions[id]?.displayTitle
      const label = title && title !== id && title !== w.title ? title : ''
      options.set(id, w.title + ' / ' + (id === current
        ? [label, t('active')].filter(Boolean).join(' · ') : (label || id)))
    }
  }
  const variables = data?.variables ?? []
  for (const row of variables) if (row.scope === scope && row.target && !options.has(row.target)) options.set(row.target, row.target)
  const preferred = scope === 'workspace' ? active?.id : current
  const target = scope === 'global' ? '' : [chosen, preferred].find(id => id && options.has(id)) ?? options.keys().next().value ?? ''
  const at = { scope, target }
  const rows = variables.filter(row => same(row, at) && (row.name + ' ' + row.description).toLowerCase().includes(query.toLowerCase().trim()))
    .sort((a, b) => a.name.localeCompare(b.name))
  const start = (action: Edit['action'], row?: Variable) => data && open({ at, action, row, revision: data.revision, protection: data.protection })
  return <section className="ov-env" data-ov-environment="">
    <style>{styles}</style>
    <SettingsTabs label={t('title')}>
      {scopes.map(key => <button type="button" className="vk-dir-row" key={key} data-scope={key}
        aria-current={key === scope ? 'page' : undefined} onClick={() => {
          choose(key); select(''); search('')
        }}>{t(key)} <small>{variables.filter(v => v.scope === key).length}</small></button>)}
    </SettingsTabs>
    <p>{t('priority')}</p>
    {data && !data.protection.streaming && <aside className="ov-env-risk" role="status">{t('unprotected')}</aside>}
    <div className="ov-env-card vk-panel-card">
      <div className="ov-env-line ov-env-actions">
        {scope !== 'global' && <select aria-label={t(scope)} value={target} onChange={e => select(e.target.value)}>
          {[...options].map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>}
        <input type="search" placeholder={t('search')} aria-label={t('search')} value={query} onChange={e => search(e.target.value)} />
        <button type="button" onClick={() => reload(revision + 1)}>{t('reload')}</button>
        <button type="button" className="primary" disabled={!data || (scope !== 'global' && !target)}
          onClick={() => start('create')}>＋ {t('add')}</button>
      </div>
      {error && <p role="alert">{t('error')}</p>}
      {data && !rows.length && <div className="ov-env-empty">
        {t(!target && scope !== 'global' ? 'noTarget' : query ? 'noResults' : 'empty')}
      </div>}
      {rows.map(row => <article key={row.name} data-variable={row.name}>
        <div>
          <div className="ov-env-line"><code>{row.name}</code><small data-secret={row.secret}>{t(row.secret ? 'secret' : 'public')}</small>
            {row.inject && data?.protection.streaming && <small data-injected>{t('injected')}</small>}</div>
          {row.description && <p>{row.description}</p>}
        </div>
        <div>{row.secret ? <small>{t('masked')}</small> : <><code>{row.value}</code><p>{row.shell}</p></>}
          {row.mcp && <button type="button" className="ov-env-copy" title={'${credential:' + row.mcp + '}'} onClick={async () => {
            try { await navigator.clipboard.writeText('${credential:' + row.mcp + '}'); copy(row.mcp!); setTimeout(() => copy(''), 1500) }
            catch { setError(true) }
          }}>{t(copied === row.mcp ? 'copied' : 'copy')}</button>}
        </div>
        <div className="ov-env-line">
          <button type="button" onClick={() => start('save', row)}>{t('edit')}</button>
          <button type="button" onClick={() => start('delete', row)}>{t('remove')}</button>
        </div>
      </article>)}
    </div>
    <small>{t('explain')}</small>
    {edit && <Editor edit={edit} t={t} cancel={() => open(undefined)} done={next => { setData(next); open(undefined); setError(false) }} />}
  </section>
}

type LivePrompt = Prompt & { protection: Protection }
function RequestDialog({ info, t, close }: { info: LivePrompt; t: EnvText; close(): void }) {
  const form = useRef<HTMLFormElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  async function answer(action: 'submit' | 'decline') {
    if (busy || !form.current) return
    const input = new FormData(form.current)
    const values = action === 'decline' ? [] : info.fields.filter(f => input.get('item:' + f.name)).map(f => ({
      name: f.name, scope: input.get('scope:' + f.name), value: input.get('item:' + f.name), inject: input.has('inject:' + f.name),
    }))
    if (!values.length && action === 'submit') { setError(true); return }
    setBusy(true)
    try { await send({ action, id: info.id, session: info.session, values }); close() }
    catch { setError(true); setBusy(false) }
  }
  return <Modal title={t('request')} cancel={() => void answer('decline')}>
    <style>{styles}</style>
    <p>{info.reason}</p><small>{t('private')}</small>
    <form ref={form} onSubmit={e => e.preventDefault()} autoComplete="off">
      {!info.protection.streaming && <p role="status">{t('unprotected')}</p>}
      {info.fields.some(field => !managedName(field.name)) && <Risk t={t} protection={info.protection} />}
      {info.fields.map((f, index) => <div className="ov-env-field" key={f.name}>
        <div className="ov-env-line"><code>{f.name}</code>
          <select aria-label={f.name + ' · ' + t('session')} name={'scope:' + f.name} defaultValue="session">
            {scopes.filter(s => s !== 'workspace' || info.workspace).map(s => <option key={s} value={s}>{t(s)}</option>)}
          </select>
        </div>
        {f.description && <small>{f.description}</small>}
        <ValueInput label={'item:' + f.name} secret t={t} autoFocus={!index} />
        <Injection t={t} name={f.name} field={'inject:' + f.name} protection={info.protection} />
      </div>)}
      {error && <p role="alert">{t('error')}</p>}
      <footer><button type="button" disabled={busy} onClick={() => answer('decline')}>{t('decline')}</button>
        <button type="button" className="primary" disabled={busy} onClick={() => answer('submit')}>{t('save')}</button>
      </footer>
    </form>
  </Modal>
}

export function RequestPanel({ t, useSessions }: Props) {
  const session = useSessions(s => Object.values(s.byId).find(chat => chat.retainedBy.mainView && chat.running)?.id)
  const [info, setInfo] = useState<LivePrompt | null>(null)
  useEffect(() => {
    if (!session) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      if (!document.hidden) {
        try {
          const next = await send<LivePrompt | null>({ action: 'pending', session }, controller.signal)
          if (!controller.signal.aborted) setInfo(prev => prev?.id === next?.id ? prev : next)
        } catch { if (!controller.signal.aborted) setInfo(null) }
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 1500)
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer); setInfo(null) }
  }, [session])
  return info && info.session === session ? <RequestDialog key={info.id} info={info} t={t} close={() => setInfo(null)} /> : null
}
