import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { studioId, studioOrigin, workspacePattern } from '../accounts/studio.ts'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import type { AccountDirectory, AccountSource } from '../accounts/contracts.ts'
import { canOmitName, platformId, isStepPlan, signInMethod } from '../accounts/contracts.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import { profileOptions, type ModelRemote, type Profile, type SettingsSchema } from '../harness/providers.ts'
import type { availableEntries } from './brands.ts'
import { ProviderIcon } from './icon.tsx'
import type { Translate } from './locales.ts'
import { ProviderEditor } from './provider-editor.tsx'
import { accounts, Login } from './accounts.tsx'
import { AccountControls, planOwner, signInLink, usePlan } from './plan.tsx'

interface Props {
  t: Translate
  plan: ReturnType<typeof usePlan>
  family?: string
  available: ReturnType<typeof availableEntries>
  info?: AccountDirectory
  profiles: Map<string, Profile>
  pi?: SettingsNamespaceView
  schema: SettingsSchema
  taken: Set<string>
  remote: ModelRemote
  initial?: Profile
  account?: AccountSource
  caption(id: string, name: string): string
  onLogin(info: AccountDirectory): void
  retryPoll?(): void
  close(): void
  done(id?: string, keyError?: boolean, account?: string, nameError?: boolean): void
}

export function accountFirst(source: AccountSource) {
  return source.managed || source.id === platformId || source.deviceLogin || (source.oauth && !source.key)
    || (source.key && (source.maintained || source.tokenPlan))
}

export function Providers(props: Props) {
  const { t, plan, profiles, info, initial, close, done, caption } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, lock] = useState(false)
  const [familyId, setFamily] = useState(props.family)
  const [authorize, setAuthorize] = useState(false)
  const [loginId, track] = useState<string>()
  const [planDraft, setPlanDraft] = useState<string | null>(null)
  const addition = usePlan(planDraft)
  const [target, select] = useState(props.account?.id ?? initial?.route.provider)
  const [query, search] = useState('')
  const [label, setLabel] = useState('')
  const [key, setKey] = useState('')
  const [workspace, setWorkspace] = useState('')
  const [failed, fail] = useState(false)
  const [mode, setMode] = useState<'account' | 'advanced'>()
  const source = info?.sources.find(s => s.id === target)
  const managed = mode === 'advanced' ? undefined : props.account ??
    (source && (mode === 'account' || (!initial && accountFirst(source))) ? source : undefined)
  const pending = managed && info?.challenge?.addition?.provider === managed.id ? info.challenge : undefined
  const method = managed && signInMethod(managed)
  const alternateLogin = method && (method !== 'api_key' || !managed?.maintained)
  const login = managed && (!managed.key || authorize) ? method : undefined
  const optional = managed && info && canOmitName(managed, info.accounts)
  const requiresKey = managed?.key && !login
  const studio = managed?.id === studioId
  const missing = (requiresKey && !key.trim()) || (studio && !workspacePattern.test(workspace.trim()))
  const chat = !managed && target === planId
  const row = target ? profiles.get(target) : undefined
  // Freeze the form's settings revision when the user selects an entry.
  // 选择时固定配置版本，后台刷新不能让旧草稿覆盖新配置。
  const [draft, edit] = useState(initial ?? (props.account && profiles.get(props.account.id)))
  function switchMode(next: 'account' | 'advanced') {
    setMode(next)
    setKey('')
    setAuthorize(false)
    fail(false)
  }
  const [pi] = useState(props.pi)
  const options = profileOptions(props.schema, draft?.namespace ?? pi, draft && [...draft.route.settingsPath])
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    // The host also handles Escape on document. A form swap can temporarily leave focus on body.
    // 切换表单时焦点可能回到 body，避免同一个 Esc 同时关闭设置窗口。
    const owner = node.ownerDocument
    const guard = (event: KeyboardEvent) => {
      if (node.open && event.target === owner.body && event.key === 'Escape') event.stopPropagation()
    }
    owner.addEventListener('keydown', guard, true)
    return () => {
      owner.removeEventListener('keydown', guard, true)
      node.close()
    }
  }, [])
  useLayoutEffect(() => {
    dialog.current?.querySelector<HTMLElement>('input:not(:disabled), .ov-account button, .ov-options button')?.focus()
  }, [target, mode, familyId])
  useEffect(() => {
    if (chat && plan.status?.signedIn) done(planId)
  }, [chat, plan.status?.signedIn, done])
  useEffect(() => {
    if (!planDraft || !addition.status) return
    if (addition.status.signedIn) done(planId, false, planDraft)
    else if (!addition.status.pending) {
      fail(!!addition.status.problem)
      setPlanDraft(null)
    }
  }, [planDraft, addition.status, done])

  useEffect(() => {
    if (pending?.addition) {
      track(pending.id)
      setLabel(pending.addition.label)
      setAuthorize(true)
    } else if (loginId && info) {
      const saved = info.accounts.find(a => a.id === loginId && a.ready)
      if (saved) done(saved.provider, false, saved.id)
    }
  }, [pending, loginId, info, done])

  const entries = props.available.filter(item => props.family ? item.family.id === props.family : !item.existing)
  const maintained = new Set(info?.sources.filter(s => s.maintained).map(s => s.id))
  const badge = <span className="ov-maintainer">{t('maintained')}</span>
  const needle = query.toLowerCase().trim()
  const families = new Map(entries.filter(({ id, name, family }) =>
    [id, name, family.name, caption(id, name)].some(label => label.toLowerCase().includes(needle)))
    .map(({ family }) => [family.id, family]))
  const family = families.get(familyId ?? '')
  const title = managed ? t('addAccount') + ' · ' + caption(managed.id, managed.name) : chat ? t('chatgpt')
    : row || draft ? (draft ?? row)!.route.displayName : target === '' ? t('customService')
      : family ? family.name + ' · ' + t('pickEntry') : t('addService')
  function back() {
    if (target === undefined) setFamily(undefined)
    else if (mode === 'advanced') switchMode('account')
    else {
      setMode(undefined)
      edit(undefined)
      select(undefined)
    }
    track(undefined)
    setLabel('')
    setKey('')
    setWorkspace('')
    setAuthorize(false)
    fail(false)
  }
  function dismiss() {
    if (busy || addition.busy || (chat && plan.busy)) return
    if (planDraft) void addition.run('cancel')
    if (chat && plan.status?.pending) void plan.run('cancel')
    close()
  }
  return <dialog className="ov-modal" ref={dialog} aria-label={title}
    onCancel={e => { e.preventDefault(); dismiss() }}
    onKeyDown={e => { if (e.key === 'Escape' || e.key === 'Tab') e.stopPropagation() }}
    onClick={e => {
      if (e.target !== dialog.current) return
      const box = dialog.current.getBoundingClientRect()
      if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) dismiss()
    }}>
    <div className="ov-heading">
      {!pending && !planDraft && !initial && !props.account && ((family && !props.family) || target !== undefined) && <button type="button" aria-label={t('back')}
        disabled={busy || (chat && (plan.busy || plan.status?.pending))} onClick={back}>←</button>}
      <h2>{title}</h2>
      <button type="button" disabled={busy} aria-label={t('close')} onClick={dismiss}>×</button>
    </div>
    {target === undefined && family ? <div className="ov-options" key={family.id}>
      {entries.filter(item => item.family.id === family.id).map(({ id, name }) =>
        <button data-add={id} type="button" key={id} onClick={() => {
          edit(profiles.get(id))
          select(id)
        }}>
          <ProviderIcon id={id} name={family.name} />
          <span><strong>{caption(id, name)}</strong>
            <small>{id}</small>
          </span>
          {maintained.has(id) && badge}
          <span aria-hidden="true">›</span>
        </button>)}
    </div> : target === undefined ? <>
      <div className="ov-search">
        <label><input type="search" placeholder={t('findService')} aria-label={t('findService')}
          value={query} onChange={e => search(e.target.value)} /></label>
      </div>
      <div className="ov-options">
        {pi && options.protocols.length > 0 && !needle &&
          <button type="button" data-add="custom" onClick={() => select('')}><b>+</b>{t('customService')}</button>}
        {[...families.values()].map(item => <button data-family={item.id} type="button" key={item.id}
          onClick={() => setFamily(item.id)}>
          <ProviderIcon id={item.id} name={item.name} />
          <strong>{item.name}</strong>
          {entries.some(e => e.family.id === item.id && maintained.has(e.id)) && badge}
          <span aria-hidden="true">›</span>
        </button>)}
      </div>
      {!families.size && needle && <p>{t('noResults')}</p>}
    </> : planDraft ? <fieldset className="ov-account-login">
      <strong>{label}</strong>
      <AccountControls t={t} plan={addition} />
    </fieldset> : pending?.addition ? <fieldset className="ov-account-login" disabled={busy}>
      <strong>{pending.addition.label}</strong>
      <Login key={pending.step} view={pending} t={t} run={async body => {
        if (busy) return false
        lock(true)
        fail(false)
        try {
          const next = await accounts(body)
          props.onLogin(next)
          if (body.action === 'cancel') close()
          return true
        } catch { fail(true); return false }
        finally { lock(false) }
      }} />
      {failed && <p role="alert">{t('accountFail')}</p>}
      {props.retryPoll && <p role="alert">{t('accountFail')} <button type="button" onClick={props.retryPoll}>
        {t('retry')}</button></p>}
    </fieldset> : managed ? <form className="ov-editor ov-add-account" onSubmit={async e => {
      e.preventDefault()
      if (busy || (!optional && !label.trim()) || missing) return
      lock(true)
      fail(false)
      try {
        const request = accounts({ action: 'add', provider: managed.id, binding: managed.binding,
          ...(managed.id === planId && { owner: planOwner, language: t('languageTag') }),
          label: label.trim() || null, method: login, key: requiresKey ? key : undefined, workspaceId: studio ? workspace.trim() : undefined })
        setKey('')
        const next = await request
        if (managed.id === planId) {
          if (!next.pendingPlan) throw new Error('ChatGPT sign-in unavailable.')
          const url = signInLink(next.pendingPlan.authorizationUrl)
          setPlanDraft(next.pendingPlan.id)
          window.open(url, '_blank', 'noopener,noreferrer')
          return
        }
        if (login) {
          if (next.challenge?.addition?.provider !== managed.id) throw new Error('Provider sign-in unavailable.')
          track(next.challenge.id)
          props.onLogin(next)
          return
        }
        const row = next.accounts.find(a => a.provider === managed.id && (label.trim() ? a.label === label.trim() : a.unnamed) && a.ready)
        if (!row) throw new Error('Account not ready.')
        done(managed.id, false, row.id)
      } catch { fail(true) }
      finally { lock(false) }
    }}>
      {draft && !managed.managed && managed.id !== platformId && <div className="ov-actions">
        <button type="button" disabled={busy} onClick={() => switchMode('advanced')}>{t('advancedConfig')}</button>
      </div>}
      <p>{studio ? (workspacePattern.test(workspace.trim()) ? studioOrigin(workspace.trim()) :
        'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com') : managed.endpoint}</p>
      {managed.key && alternateLogin && <div className="ov-actions ov-methods">
        <button type="button" disabled={busy} aria-pressed={!authorize} onClick={() => setAuthorize(false)}>{t('accountKey')}</button>
        <button type="button" disabled={busy} aria-pressed={authorize} onClick={() => { setAuthorize(true); setKey('') }}>
          {managed.deviceLogin ? t(isStepPlan(managed.id) ? 'stepLogin' : 'deviceLogin') : method === 'oauth' ? 'OAuth' : t('accountLogin')}
        </button>
      </div>}
      <p>{t(requiresKey ? 'serviceKey' : managed.deviceLogin && !isStepPlan(managed.id) ? 'codeHint' : 'serviceLogin')}</p>
      <label>{t('accountLabel')}
        <input autoComplete="off" value={label} onChange={e => setLabel(e.target.value)}
          required={!optional} placeholder={optional ? t('optionalAccount') : undefined} maxLength={48} disabled={busy} />
      </label>
      {studio && <label>{t('studioWorkspace')}
        <input autoComplete="off" required placeholder="ws-…" pattern={workspacePattern.source} value={workspace}
          onChange={e => setWorkspace(e.target.value.trim())} disabled={busy} />
      </label>}
      {requiresKey && <label>{t('accountKey')}
        <input type="password" autoComplete="off" required value={key}
          onChange={e => setKey(e.target.value)} disabled={busy} />
      </label>}
      <div className="ov-actions">
        <button className="ov-primary" type="submit" disabled={busy || (!optional && !label.trim()) || missing}>
          {t(login || managed.id === planId ? 'accountContinue' : 'addAccount')}</button>
      </div>
      {failed ? <p role="alert">{t('accountFail')}</p> :
        loginId && info?.failed === loginId && login && <p role="alert">{t('loginFailed')}</p>}
    </form> : chat ? <AccountControls t={t} plan={plan} />
      : <>
        {source && !source.custom && <div className="ov-actions">
          <button type="button" disabled={busy} onClick={() => switchMode('account')}>{t('addAccount')}</button>
        </div>}
        <ProviderEditor {...props} {...options} pi={pi} row={draft} busy={busy} lock={lock}
          managedModels={!!source?.modelApis?.length} source={source} />
      </>}
  </dialog>
}
