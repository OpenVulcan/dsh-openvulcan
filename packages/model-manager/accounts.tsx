import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { studioOrigin } from '../accounts/studio.ts'
import { accountPath, canOmitName, platformId, isStepPlan, type AccountDirectory, type AccountRow, type AccountSource, type Challenge } from '../accounts/contracts.ts'
import { commitProfile, removeProfile, type ModelRemote, type Profile } from '../harness/providers.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import type { Translate } from './locales.ts'
import { isEnabled, type Visibility } from '../core/catalog.ts'
import { enabled } from './library.tsx'
import type { Service } from './brands.ts'
import type { ModelWorkspace } from './navigation.ts'
import { AccountUsage, useUsage } from './usage.tsx'
import { usageMeterTone } from './usage-meter.tsx'
import { AccountControls, usePlan } from './plan.tsx'

export function accounts(body: { action: 'refresh-models' }): Promise<{ failed: boolean }>
export function accounts(body?: Record<string, unknown>): Promise<AccountDirectory>
export async function accounts(body: Record<string, unknown> = { action: 'status' }): Promise<AccountDirectory | { failed: boolean }> {
  const response = await fetch(accountPath, {
    method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body), cache: 'no-store', redirect: 'error',
  })
  if (!response.ok) throw new Error('Account operation failed.')
  return response.json()
}

type Action = (body: Record<string, unknown>) => Promise<boolean>

const glyphs = {
  edit: 'M14 5l5 5M4 20l5-1L21 7a2 2 0 0 0 0-3l-1-1a2 2 0 0 0-3 0L5 15z',
  eye: 'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0',
  refresh: 'M3 11a9 9 0 0 1 15-6l3 3m0-5v5h-5M21 13a9 9 0 0 1-15 6l-3-3m0 5v-5h5',
  more: 'M4 12h.1M12 12h.1M20 12h.1',
}

function Shortcut({ icon, label, disabled, onClick, open, pressed }: {
  icon: keyof typeof glyphs; label: string; disabled?: boolean; onClick(): void; open?: boolean; pressed?: boolean
}) {
  return <button type="button" className={icon === 'eye' ? 'ov-shortcut vk-ms-scope-button' : 'ov-shortcut'} title={label} aria-label={label}
    aria-pressed={pressed} aria-expanded={open} aria-haspopup={icon === 'more' ? 'menu' : undefined} disabled={disabled} onClick={onClick}>
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={icon === 'more' ? 4 : 1.65} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={glyphs[icon]} />
    </svg>
  </button>
}

export function Login({ view, t, run }: { view: Challenge; t: Translate; run: Action }) {
  const url = view.url && URL.parse(view.url)
  const [value, setValue] = useState(view.choices?.[0]?.id ?? '')
  return <div className="ov-account">
    <p>{view.message ?? t(view.code ? 'codeHint' : url && isStepPlan(view.addition?.provider ?? '') ? 'stepHint' : 'accountWorking')}</p>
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
      <button type="button" onClick={() => void run({ action: 'cancel', id: view.id })}>{t('cancel')}</button>
    </div>
  </div>
}

function useAccountAction(saved: (info: AccountDirectory) => void) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState(false)
  const run: Action = async body => {
    if (busy) return false
    setBusy(true)
    setFailure(false)
    try {
      saved(await accounts(body))
      return true
    } catch {
      setFailure(true)
      return false
    } finally { setBusy(false) }
  }
  return { run, busy, failure }
}

function UsageLogin({ id, binding, info, state, disabled, t, run }: {
  id: string; binding: string; info: AccountDirectory; state: ReturnType<typeof useUsage>
  disabled: boolean; t: Translate; run: Action
}) {
  const initiated = useRef(false)
  const pending = info.challenge?.usage && info.challenge.id === id ? info.challenge : undefined
  const link = pending?.url && URL.parse(pending.url)
  const href = link && link.origin === 'https://account.qianwenai.com' && !link.username && !link.password ? link.href : undefined
  useEffect(() => {
    if (!initiated.current || !href) return
    initiated.current = false
    window.open(href, '_blank', 'noopener,noreferrer')
  }, [href])
  const failed = info.usageFailure?.id === id ? info.usageFailure.reason : undefined
  if (pending) return <div className="vk-ms-usage-note ov-usage-login">
    <span>{t('qwenHint')}</span>
    <span>{t('pending')}</span>
    {href && <a href={href} target="_blank" rel="noreferrer">{t('browser')} ↗</a>}
    <button type="button" disabled={disabled} onClick={() => {
      initiated.current = false
      void run({ action: 'cancel', id })
    }}>{t('cancel')}</button>
  </div>
  if (!state.error && !state.data) return null
  return <>
    {failed && failed !== state.error && <span role="alert" className="vk-ms-account-error">{t(failed)}</span>}
    <div className="vk-ms-usage-note ov-usage-login">
      {state.error === 'qwenNotLinked' && !failed && <span>{t(state.error)}</span>}
      {state.error && <button type="button" disabled={disabled || !!info.challenge}
        title={t('qwenHint')} onClick={() => {
          initiated.current = true
          void run({ action: 'usage-login', id, binding }).then(ok => { if (!ok) initiated.current = false })
        }}>{t('qwenLogin')}</button>}
      {state.error !== 'qwenNotLinked' && <button type="button" disabled={disabled}
        onClick={() => void run({ action: 'usage-disconnect', id, binding })}>{t('qwenDisconnect')}</button>}
    </div>
  </>
}

export function ExtraAccess({ row, source, info, t, run }: {
  row: AccountRow; source?: AccountSource; info: AccountDirectory; t: Translate; run: Action
}) {
  const login = (method: string) => void run({ action: 'login', id: row.id, method })
  return <>
    {row.blocked ? <p role="alert">{t('accountBlocked')}</p>
      : !info.challenge?.usage && info.challenge?.id === row.id ? <Login key={info.challenge.step} t={t} run={run} view={info.challenge} />
      : <div className="ov-actions">
        {source?.oauth && !(source.deviceLogin && row.hasKey) && <button type="button" disabled={!!info.challenge} onClick={() => login('oauth')}>{source.deviceLogin ? t('deviceLogin') : 'OAuth'}</button>}
        {source?.interactive && <button type="button" disabled={!!info.challenge}
          onClick={() => login(row.provider === platformId ? 'platform' : 'api_key')}>{t('accountLogin')}</button>}
      </div>}
    {info.failed === row.id && <p role="alert">{t('loginFailed')}</p>}
  </>
}

function AccountDialog({ title, busy, close, t, children }: {
  title: string; busy: boolean; close(): void; t: Translate; children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = ref.current!
    node.showModal()
    node.querySelector('input')?.select()
    return () => node.close()
  }, [])
  return <dialog className="ov-modal ov-account-dialog" ref={ref} aria-label={title}
    onCancel={e => { e.preventDefault(); if (!busy) close() }}
    onKeyDown={e => { if (e.key === 'Escape' || e.key === 'Tab') e.stopPropagation() }}>
    <div className="ov-heading">
      <h2>{title}</h2>
      <button type="button" disabled={busy} aria-label={t('close')} onClick={close}>×</button>
    </div>
    {children}
  </dialog>
}

function CredentialMenu({ t, disabled, remove, detach }: {
  t: Translate; disabled: boolean; remove?: () => void; detach?: () => void
}) {
  const [open, show] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const root = box.current!
    const outside = (event: Event) => { if (!root.contains(event.target as Node)) show(false) }
    const owner = root.ownerDocument
    owner.addEventListener('pointerdown', outside, true)
    owner.addEventListener('focusin', outside, true)
    root.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true })
    return () => {
      owner.removeEventListener('pointerdown', outside, true)
      owner.removeEventListener('focusin', outside, true)
    }
  }, [open])
  return <div className="ov-credential-menu" ref={box} onKeyDown={event => {
    if (open && event.key === 'Escape') {
      event.stopPropagation()
      event.preventDefault()
      show(false)
      box.current?.querySelector('button')?.focus({ preventScroll: true })
    }
  }}>
    <Shortcut icon="more" label={t('accountDetails')} open={open} onClick={() => show(!open)} />
    {open && <div role="menu" aria-label={t('accountDetails')}>
      {([['removeAccount', detach], ['deleteCredential', remove]] as const).map(([label, action]) => action &&
        <button type="button" key={label} role="menuitem" disabled={disabled} onClick={() => {
          box.current?.querySelector('button')?.focus({ preventScroll: true })
          show(false)
          action()
        }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" />
          </svg>{t(label)}
        </button>)}
    </div>}
  </div>
}

interface CardsProps {
  entry: Service; info?: AccountDirectory; base?: AccountSource; current: string; disabled: boolean; title: string
  profile?: Profile; remote: ModelRemote; reload(): Promise<void>
  plan: ReturnType<typeof usePlan>; t: Translate; workspace: ModelWorkspace
  flags?: Visibility; toggle(id: string, value: boolean): void
  saved(next: AccountDirectory): void; choose(id: string): void
}

type CardProps = CardsProps & { route: Service['routes'][number] }
type Editor = 'rename' | 'credential' | 'remove' | 'detach'

function AccountCard({ entry, info, base, current, disabled, title, profile, remote, reload, plan, t, workspace,
  saved, choose, flags, toggle, route: { group, label } }: CardProps) {
  const id = group.id
  const row = info?.accounts.find(a => a.id === id)
  const original = id === base?.id
  const optional = base && info && canOmitName(base, info.accounts, id)
  const selected = current === id
  const chat = entry.id === planId && !row?.blocked
  const [editor, setEditor] = useState<Editor>()
  const challengeId = info?.challenge?.usage ? undefined : info?.challenge?.id
  useEffect(() => {
    if (challengeId === id && selected) setEditor('credential')
  }, [challengeId, id, selected])
  const [draft, edit] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState(false)
  const { run, busy, failure } = useAccountAction(saved)
  const locked = disabled || busy || saving || (chat && plan.busy)
  const on = isEnabled(flags ?? {}, id)
  const active = group.models.filter(enabled).length
  const ready = chat ? plan.status?.signedIn : row ? row.ready && !row.blocked
    : profile?.credential?.configured || base?.nativeCredential || group.models.length > 0
  const spec = base?.usage && (row ? row.ready && !row.blocked : !base.managed) ? base.usage : undefined
  const usage = useUsage({ id, spec, namespace: base?.usageNamespace, t, store: workspace.usage })
  const personal = spec?.protocol === 'qianwen-personal'
  const chip = entry.id === 'minimax-cn' ? t('china') : entry.id === 'minimax' ? t('global') : title
  const name = label ?? usage.data?.accountName ?? t('originalAccount')
  const low = spec?.protocol === 'go.v1' && usage.data?.windows.some(w =>
    w.remaining !== undefined && usageMeterTone(w.remaining) === 'bad')
  const status = !on ? 'off' : row?.blocked ? 'bad' : ready && !low ? 'ok' : 'warn'
  const email = chat && plan.status?.email
  const reference = original && profile?.credential?.configured && profile.credential.writable &&
    typeof profile.data.apiKeyEnv === 'string' && profile.data.apiKeyEnv
  const native = original && base.nativeCredential
  const canRemove = !!row || !!reference || native || (chat && (ready || plan.status?.problem === 'storage'))
  const shared = info?.accounts.some(account => account.provider === id)
  const canDetach = original && profile?.removable && !chat && id !== platformId &&
    (!shared || (profile.route.declared === false && !profile.data.baseURL && !profile.data.api &&
      !Object.keys(profile.data.headers ?? {}).length))
  const removing = editor === 'remove' || editor === 'detach'
  const actionLabel = editor === 'detach' ? 'removeAccount' : editor === 'remove' ? 'deleteCredential' : 'editCredential'
  const acceptsKey = !!base?.key && !row?.blocked && (row ? !row.ready || row.hasKey : original && !!profile && !native)
  const canSignIn = !!row && (base?.interactive || base?.oauth)
  function open(next?: Editor) {
    edit(next === 'rename' ? label ?? '' : '')
    setError(false)
    setEditor(next)
  }
  async function confirm(reset = false) {
    if (locked || !editor) return
    setSaving(true)
    setError(false)
    try {
      if (editor === 'rename') {
        const value = reset || (optional && !draft.trim()) ? null : draft.trim()
        saved(await accounts(row ? { action: 'rename', id, label: value } : {
          action: 'name-original', provider: id, binding: base!.binding, previous: label ?? null, label: value,
        }))
      } else if (editor === 'detach' && canDetach) {
        await removeProfile(remote, profile)
        await reload()
      } else if (editor === 'remove' && canRemove) {
        if (row) saved(await accounts({ action: 'remove', id }))
        else if (chat) {
          if (!await plan.run('disconnect')) throw new Error()
        } else if (native) {
          saved(await accounts({ action: 'remove-native', provider: id, binding: base.binding }))
        } else if (reference) {
          const current = await remote.settings.describe()
          if (!current.ok || !current.value.writable ||
            current.value.namespaces.find(n => n.ns === profile!.namespace.ns)?.revision !== profile!.namespace.revision ||
            !(await remote.credentials.unset(reference)).ok) throw new Error()
          await reload()
        }
      } else if (editor === 'credential' && acceptsKey && draft.trim()) {
        if (row) saved(await accounts({ action: 'replace-key', id, key: draft.trim() }))
        else {
          if (!await commitProfile(remote, profile!, {}, draft.trim())) throw new Error()
          await reload()
        }
      } else return
      // Reference edits bypass account commands. Unlink only after a successful update.
      // 原生引用直接通过宿主配置接口修改，成功后再清除该账号的用量授权。
      if (personal && original && (editor === 'detach' || (editor === 'remove' && !native) || editor === 'credential')) {
        await accounts({ action: 'usage-disconnect', id, binding: base.binding })
      }
      open()
    } catch { setError(true) }
    finally { setSaving(false) }
  }
  const renameTitle = t(label ? 'renameAccount' : 'nameOriginal')
  return <div className="vk-ms-account" data-account={id} data-original={original || undefined}
    data-current={selected || undefined} data-state={status}>
    <div className="vk-ms-account-top">
      <div className="vk-ms-account-name">
        {group.models.some(m => m.isDefault) && <svg className="vk-ms-account-default" viewBox="0 0 24 24"
          role="img" aria-label={t('defaultLabel')}><path d="M12 1.8l3.3 6.7 7.4 1.1-5.4 5.2 1.3 7.4L12 18.7l-6.6 3.5 1.3-7.4-5.4-5.2 7.4-1.1z" /></svg>}
        <span className="vk-ms-chip" title={chip}>{chip}</span>
        <strong title={name}>{name}</strong>
        {(original || row) && <Shortcut icon="edit" label={renameTitle} disabled={locked} onClick={() => open('rename')} />}
      </div>
      {(canRemove || canDetach) && <CredentialMenu t={t} disabled={locked || (chat && !!plan.status?.pending)}
        detach={canDetach ? () => open('detach') : undefined} remove={canRemove ? () => open('remove') : undefined} />}
    </div>
    {email && <div className="ov-account-identity" title={email}>{email}</div>}
    {row?.workspaceId && <div className="ov-account-identity" title={studioOrigin(row.workspaceId)}>
      {t('studioWorkspace')} · {row.workspaceId}
    </div>}
    <AccountUsage state={usage} t={t} spec={spec} source={base}>
      {personal && base && info && <>
        <UsageLogin id={id} binding={base.binding} info={info} state={usage} t={t} disabled={locked} run={run} />
        {failure && !editor && <span role="alert" className="vk-ms-account-error">{t('accountFail')}</span>}
      </>}
    </AccountUsage>
    <footer className="vk-ms-account-foot">
      <span className="vk-ms-status" data-state={status}><i />
        {t(!on ? 'accountOff' : !ready ? 'accountInactive' : low ? 'quotaLow' : 'accountReady')} · {t('accountModels').replace('{count}', String(active))}
      </span>
      <div className="vk-ms-account-actions">
        <div className="vk-ms-account-shortcuts">
          {(chat || row || acceptsKey) && <Shortcut icon="edit" label={t('editCredential')} disabled={locked}
            onClick={() => open('credential')} />}
          {spec && usage.error !== 'qwenNotLinked' && <Shortcut icon="refresh" label={t(usage.data ? 'refreshUsage' : 'queryUsage')}
            disabled={usage.pending} onClick={usage.query} />}
        </div>
        <span className="vk-ms-account-controls">
          {entry.routes.length > 1 && <Shortcut icon="eye" label={t('showModels')} pressed={selected} onClick={() => choose(id)} />}
          <button type="button" className="vk-switch" role="switch" data-state={on ? 'checked' : 'unchecked'}
            aria-label={t('accountVisibility') + ' · ' + name} aria-checked={on} title={t('accountVisibility')}
            disabled={disabled} onClick={() => toggle(id, !on)} />
        </span>
      </div>
    </footer>
    {editor && <AccountDialog t={t} busy={locked} close={() => open()}
      title={editor === 'rename' ? renameTitle : t(actionLabel) + ' · ' + name}>
      {editor === 'credential' && <fieldset className="ov-card-controls" disabled={locked}>
        {base?.endpoint && !row?.blocked && <small className="ov-endpoint">
          {row?.workspaceId ? studioOrigin(row.workspaceId) : base.endpoint}
        </small>}
        {chat ? <AccountControls t={t} plan={plan} /> : row && info &&
          <ExtraAccess row={row} info={info} source={base} run={run} t={t} />}
        {!chat && !row?.blocked && !acceptsKey && !canSignIn && <p>{t('externalCredential')}</p>}
        {failure && <p role="alert">{t('accountFail')}</p>}
      </fieldset>}
      {removing ? <>
        <p>{t(editor === 'detach' ? 'removeHint' : row ? 'confirmRemove' : chat ? 'confirm' : native ? 'originalKeyHint' : 'removeKeyHint')}</p>
        <div className="ov-actions">
          <button type="button" disabled={locked} onClick={() => open()}>{t('cancel')}</button>
          <button type="button" className="ov-danger" disabled={locked || !(editor === 'detach' ? canDetach : canRemove)}
            onClick={() => void confirm()}>{t(actionLabel)}</button>
        </div>
      </> : (editor === 'rename' || (acceptsKey && !info?.challenge)) &&
        <form className="ov-name-editor" onSubmit={e => { e.preventDefault(); void confirm() }}>
          <label>{t(editor === 'rename' ? 'accountLabel' : 'editKey')}
            <input autoComplete="off" required={editor !== 'rename' || !optional} type={editor === 'rename' ? 'text' : 'password'} value={draft}
              placeholder={editor === 'rename' && optional ? t('optionalAccount') : undefined}
              maxLength={editor === 'rename' ? 48 : undefined} disabled={locked}
              onKeyDown={e => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault() }}
              onChange={e => { edit(e.target.value); setError(false) }} />
          </label>
          <div className="ov-actions">
            {editor === 'rename' && original && label && (!base?.custom || optional) && <button type="button" disabled={locked}
              onClick={() => void confirm(true)}>{t('resetName')}</button>}
            <button type="button" disabled={locked} onClick={() => open()}>{t('cancel')}</button>
            <button type="submit" className="ov-primary" disabled={locked || (!draft.trim() && !(editor === 'rename' && optional && label))}>{t('accountSave')}</button>
          </div>
        </form>}
      {error && <p role="alert">{t(editor === 'rename' ? 'nameFailed' : 'accountFail')}</p>}
    </AccountDialog>}
  </div>
}

function PlanCard(props: CardProps) {
  const plan = usePlan(props.route.group.id)
  return <AccountCard {...props} plan={plan} />
}

export function AccountCards(props: CardsProps) {
  return <div className="vk-ms-accounts">
    {props.entry.routes.map(route => {
      const Card = props.entry.id === planId && route.group.id !== planId ? PlanCard : AccountCard
      return <Card key={route.group.id} route={route} {...props} />
    })}
  </div>
}
