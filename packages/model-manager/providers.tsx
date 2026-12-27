import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import type { AccountDirectory, AccountSource } from '../accounts/contracts.ts'
import { platformId } from '../accounts/contracts.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import { profileOptions, type ModelRemote, type Profile, type SettingsSchema } from '../harness/providers.ts'
import type { availableEntries } from './brands.ts'
import { ProviderIcon } from './icon.tsx'
import type { Translate } from './locales.ts'
import { ProviderEditor } from './provider-editor.tsx'
import { accounts } from './accounts.tsx'
import { AccountControls, type usePlan } from './plan.tsx'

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
  close(): void
  done(id?: string, keyError?: boolean, account?: string): void
}

export function Providers(props: Props) {
  const { t, plan, profiles, info, initial, close, done, caption } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, lock] = useState(false)
  const [familyId, setFamily] = useState(props.family)
  const [device, setDevice] = useState(false)
  const [target, select] = useState(props.account?.id ?? initial?.route.provider)
  const [query, search] = useState('')
  const [label, setLabel] = useState('')
  const [key, setKey] = useState('')
  const [failed, fail] = useState(false)
  const [adding, add] = useState(props.account)
  const source = info?.sources.find(s => s.id === target)
  const managed = adding ?? (source?.managed || source?.id === platformId ||
    (!initial && source?.deviceLogin) ? source : undefined)
  const mini = managed?.deviceLogin
  const useDevice = mini && device
  const requiresKey = managed?.key && (mini ? !device : !managed.interactive && !managed.oauth)
  const chat = !managed && target === planId
  const row = target ? profiles.get(target) : undefined
  // Freeze the form's settings revision when the user selects an entry.
  // 选择时固定配置版本，后台刷新不能让旧草稿覆盖新配置。
  const [draft, edit] = useState(initial)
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
  }, [target, adding, familyId])
  useEffect(() => {
    if (chat && plan.status?.signedIn) done(planId)
  }, [chat, plan.status?.signedIn, done])

  const entries = props.available.filter(item => props.family ? item.family.id === props.family : !item.existing)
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
    else if (adding && !props.account) add(undefined)
    else {
      add(undefined)
      edit(undefined)
      select(undefined)
    }
    setLabel('')
    setKey('')
    setDevice(false)
    fail(false)
  }
  function dismiss() {
    if (busy || (chat && plan.busy)) return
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
      {!initial && !props.account && ((family && !props.family) || target !== undefined) && <button type="button" aria-label={t('back')}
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
          <ProviderIcon id={family.id} name={family.name} />
          <span><strong>{caption(id, name)}</strong>
            <small>{id}</small>
          </span>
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
          <span aria-hidden="true">›</span>
        </button>)}
      </div>
      {!families.size && needle && <p>{t('noResults')}</p>}
    </> : managed ? <form className="ov-editor ov-add-account" onSubmit={async e => {
      e.preventDefault()
      if (busy || !label.trim() || (requiresKey && !key.trim())) return
      lock(true)
      fail(false)
      try {
        const pending = accounts({ action: 'add', provider: managed.id, binding: managed.binding,
          label, method: useDevice ? 'oauth' : undefined, key: managed.key && !useDevice && key ? key : undefined })
        setKey('')
        const next = await pending
        const row = next.accounts.find(a => a.provider === managed.id && a.label === label.trim())
        done(managed.id, false, row?.id)
      } catch { fail(true) }
      finally { lock(false) }
    }}>
      <p>{managed.endpoint}</p>
      {mini && <div className="ov-actions ov-methods">
        <button type="button" disabled={busy} aria-pressed={!device} onClick={() => setDevice(false)}>{t('accountKey')}</button>
        <button type="button" disabled={busy} aria-pressed={device} onClick={() => { setDevice(true); setKey('') }}>{t('deviceLogin')}</button>
      </div>}
      <p>{t(useDevice ? 'codeHint' : managed.key ? 'serviceKey' : 'serviceLogin')}</p>
      <label>{t('accountLabel')}
        <input autoComplete="off" value={label} onChange={e => setLabel(e.target.value)}
          required maxLength={48} disabled={busy} />
      </label>
      {managed.key && !useDevice && <label>{t('accountKey')}
        <input type="password" autoComplete="off" required={requiresKey} value={key}
          onChange={e => setKey(e.target.value)} disabled={busy} />
      </label>}
      <div className="ov-actions">
        <button className="ov-primary" type="submit" disabled={busy || !label.trim() || (requiresKey && !key.trim())}>
          {t(useDevice ? 'accountContinue' : 'addAccount')}</button>
      </div>
      {failed && <p role="alert">{t('accountFail')}</p>}
    </form> : chat ? <AccountControls t={t} plan={plan} />
      : <>
        {source && !initial && <div className="ov-actions">
          <button type="button" disabled={busy} onClick={() => add(source)}>{t('addAccount')}</button>
        </div>}
        <ProviderEditor {...props} {...options} pi={pi} row={draft} busy={busy} lock={lock} />
      </>}
  </dialog>
}
