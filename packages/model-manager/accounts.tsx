import { useCallback, useEffect, useRef, useState } from 'react'
import { accountPath, platformId, type AccountDirectory, type AccountRow, type AccountSource, type Challenge } from '../accounts/contracts.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import type { Translate } from './locales.ts'
import { ProviderIcon } from './icon.tsx'
import { AccountControls, usePlan } from './plan.tsx'

export async function accounts(body: Record<string, unknown> = { action: 'status' }): Promise<AccountDirectory> {
  const response = await fetch(accountPath, {
    method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store', redirect: 'error',
  })
  if (!response.ok) throw new Error('Account operation failed.')
  return response.json()
}

function ChatGPT({ id, t }: { id: string; t: Translate }) {
  const plan = usePlan(id)
  return <AccountControls t={t} plan={plan} />
}

type Action = (body: Record<string, unknown>) => Promise<boolean>

export function OriginalName({ source, t, disabled, saved }: {
  source: AccountSource; t: Translate; disabled: boolean; saved(info: AccountDirectory): void
}) {
  const [draft, edit] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const original = source.originalLabel
  if (draft === undefined) return <button type="button" disabled={disabled} onClick={() => {
    setFailed(false)
    edit(original ?? '')
  }}>{t(original ? 'renameAccount' : 'nameOriginal')}</button>
  const save = async (value: string | null) => {
    if (busy || disabled || (value !== null && !value.trim())) return
    setBusy(true)
    try {
      const result = await accounts({ action: 'name-original', provider: source.id, binding: source.binding,
        previous: original ?? null, label: value })
      saved(result)
      edit(undefined)
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  return <span className="ov-name-editor">
    <input autoFocus aria-label={t('accountLabel')} placeholder={t('accountLabel')} value={draft}
      maxLength={48} disabled={busy || disabled} autoComplete="off"
      onChange={e => { edit(e.target.value); setFailed(false) }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || (e.key !== 'Enter' && e.key !== 'Escape')) return
        e.stopPropagation()
        e.preventDefault()
        if (e.key === 'Escape') edit(undefined)
        else void save(draft)
      }} />
    <button type="button" className="ov-primary" disabled={disabled || busy || !draft.trim()}
      onClick={() => void save(draft)}>{t('accountSave')}</button>
    {original && <button type="button" disabled={disabled || busy}
      onClick={() => void save(null)}>{t('resetName')}</button>}
    <button type="button" disabled={busy} onClick={() => edit(undefined)}>{t('cancel')}</button>
    {failed && <span role="alert">{t('nameFailed')}</span>}
  </span>
}

function Login({ view, t, run }: { view: Challenge; t: Translate; run: Action }) {
  const url = view.url && URL.parse(view.url)
  const [value, setValue] = useState(view.choices?.[0]?.id ?? '')
  return <div className="ov-account">
    <p>{view.message ?? t('accountWorking')}</p>
    {view.code && <strong>{view.code}</strong>}
    <div className="ov-actions">
      {url && url.protocol === 'https:' && <a href={url.href} target="_blank" rel="noreferrer">{t('browser')}</a>}
      {view.input && <>
        {view.choices ? <select aria-label={view.message} value={value} onChange={e => setValue(e.target.value)}>
          {view.choices.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
        </select> : <input autoComplete="off" aria-label={view.message} type={view.input === 'text' ? 'text' : 'password'}
          value={value} onChange={e => setValue(e.target.value)} />}
        <button type="button" className="ov-primary" onClick={() => {
          void run({ action: 'answer', id: view.id, step: view.step, input: value })
          setValue('')
        }}>{t('accountContinue')}</button>
      </>}
      <button type="button" onClick={() => void run({ action: 'cancel' })}>{t('cancel')}</button>
    </div>
  </div>
}

function Row({ row, info, run, t }: { row: AccountRow; info: AccountDirectory; run: Action; t: Translate }) {
  const source = info.sources.find(s => s.id === row.provider)
  const [editing, setEditing] = useState<'rename' | 'remove'>()
  const [name, setName] = useState(row.label)
  const login = (method: string) => void run({ action: 'login', id: row.id, method })
  return <article data-account={row.id}>
    <div className="ov-heading">
      <ProviderIcon id={row.provider} name={source?.name ?? row.provider} /><strong>{row.label}</strong>
      <small>{source?.name ?? row.provider}{row.provider !== planId && ' · ' + (row.ready ? t('connected') : t('accountInactive'))}</small>
    </div>
    {row.blocked ? <p role="alert">{t('accountBlocked')}</p>
      : row.provider === planId ? <ChatGPT id={row.id} t={t} />
      : info.challenge?.id === row.id ? <Login key={info.challenge.step} t={t} run={run} view={info.challenge} />
      : !row.ready && <div className="ov-actions">
        {source?.oauth && <button type="button" disabled={!!info.challenge} onClick={() => login('oauth')}>OAuth</button>}
        {source?.interactive && <button type="button" disabled={!!info.challenge}
          onClick={() => login(row.provider === platformId ? 'platform' : 'api_key')}>{t('accountLogin')}</button>}
      </div>}
    {info.failed === row.id && <p role="alert">{t('loginFailed')}</p>}
    <div className="ov-actions">
      {editing ? <>
        {editing === 'rename' ? <input aria-label={t('accountLabel')} value={name}
          maxLength={48} onChange={e => setName(e.target.value)} /> : <span>{t('confirmRemove')}</span>}
        <button type="button" onClick={async () => {
          if (await run({ action: editing, id: row.id, label: name })) setEditing(undefined)
        }}>{t(editing === 'rename' ? 'accountSave' : 'removeAccount')}</button>
        <button type="button" onClick={() => setEditing(undefined)}>{t('cancel')}</button>
      </> : <>
        <button type="button" onClick={() => { setName(row.label); setEditing('rename') }}>{t('renameAccount')}</button>
        <button type="button" onClick={() => setEditing('remove')}>{t('removeAccount')}</button>
      </>}
    </div>
  </article>
}

export function Accounts({ t, writable, initial, configured, saved }: {
  t: Translate; writable: boolean; initial?: string; configured: Set<string>; saved(info: AccountDirectory): void
}) {
  const [info, setInfo] = useState<AccountDirectory>()
  const [id, select] = useState<string>(initial ?? planId)
  const [name, setName] = useState('')
  const [key, setKey] = useState('')
  const [failure, setFailure] = useState(false)
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  const run: Action = useCallback(async body => {
    const current = ++generation.current
    const write = body.action !== 'status'
    if (write) setBusy(true)
    try {
      const value = await accounts(body)
      if (current !== generation.current) return false
      setInfo(value)
      setFailure(false)
      return true
    } catch {
      if (current === generation.current) setFailure(true)
      return false
    } finally { if (write) setBusy(false) }
  }, [])
  useEffect(() => {
    void run({ action: 'status' })
    return () => { generation.current++ }
  }, [run])
  useEffect(() => {
    if (busy || failure || !info?.challenge) return
    const timer = setTimeout(() => void run({ action: 'status' }), 1000)
    return () => clearTimeout(timer)
  }, [info, busy, failure, run])
  const source = info?.sources.find(s => s.id === id)
  return <fieldset className="ov-accounts" disabled={busy || !writable}>
    <p>{t('accountHint')}</p>
    {failure && <p role="alert">{t('accountFail')} <button type="button"
      onClick={() => void run({ action: 'status' })}>{t('retry')}</button></p>}
    {info && <>
      <article>
        <div className="ov-actions">
          {source && <ProviderIcon id={source.id} name={source.name} />}
          <select aria-label={t('accountProvider')} value={id} onChange={e => { select(e.target.value); setKey('') }}>
            {info.sources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <input value={name} maxLength={48} aria-label={t('accountLabel')} placeholder={t('accountLabel')}
            onChange={e => setName(e.target.value)} />
          {source?.key && <input type="password" autoComplete="off" aria-label={t('accountKey')} placeholder={t('accountKey')}
            value={key} onChange={e => setKey(e.target.value)} />}
          <button type="button" className="ov-primary" disabled={!name.trim() || !source ||
            (source.key && !source.interactive && !source.oauth && !key.trim())} onClick={async () => {
            const pending = run({ action: 'add', provider: id, binding: source?.binding, label: name, key: key || undefined })
            setKey('')
            if (await pending) setName('')
          }}>{t('addAccount')}</button>
        </div>
        {source?.endpoint && <small>{source.endpoint}</small>}
      </article>
      {info.sources.filter(s => configured.has(s.id))
        .sort((a, b) => Number(b.id === id) - Number(a.id === id))
        .map(s => <article key={s.id} data-account={s.id} data-original>
          <div className="ov-actions">
            <ProviderIcon id={s.id} name={s.name} />
            <strong>{s.originalLabel ?? t('originalAccount')}</strong>
            <small>{s.name}{s.endpoint && ' · ' + s.endpoint}</small>
            <OriginalName key={JSON.stringify([s.binding, s.originalLabel])} source={s} t={t} disabled={busy || !writable}
              saved={next => { setInfo(next); saved(next) }} />
          </div>
        </article>)}
      {info.accounts.map(row => <Row key={row.id} row={row} info={info} run={run} t={t} />)}
    </>}
  </fieldset>
}
