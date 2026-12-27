import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import type { AccountDirectory } from '../accounts/contracts.ts'
import { platformId } from '../accounts/contracts.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import { inLibrary, profileOptions, type ModelRemote, type Profile, type SettingsSchema } from '../harness/providers.ts'
import { brand } from './brands.ts'
import { ProviderIcon } from './icon.tsx'
import type { Translate } from './locales.ts'
import { ProviderEditor } from './provider-editor.tsx'
import { accounts } from './accounts.tsx'
import { AccountControls, type usePlan } from './plan.tsx'

interface Props {
  t: Translate
  plan: ReturnType<typeof usePlan>
  hasPlan: boolean
  info?: AccountDirectory
  profiles: Map<string, Profile>
  pi?: SettingsNamespaceView
  schema: SettingsSchema
  taken: Set<string>
  remote: ModelRemote
  initial?: Profile
  caption(id: string, name: string): string
  close(): void
  done(id?: string, keyError?: boolean): void
}

export function Providers(props: Props) {
  const { t, plan, hasPlan, profiles, info, initial, close, done, caption } = props
  const dialog = useRef<HTMLDialogElement>(null)
  const [busy, lock] = useState(false)
  const [target, select] = useState(initial?.route.provider)
  const [query, search] = useState('')
  const [label, setLabel] = useState('')
  const [key, setKey] = useState('')
  const [failed, fail] = useState(false)
  const managed = info?.sources.find(s => s.managed && s.id === target)
  const chat = target === planId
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
    dialog.current?.querySelector<HTMLElement>('input:not(:disabled), .ov-account button')?.focus()
  }, [target])
  useEffect(() => {
    if (chat && plan.status?.signedIn) done(planId)
  }, [chat, plan.status?.signedIn, done])

  const choices = [...(info?.sources.filter(s => s.managed && !info.accounts.some(a => a.provider === s.id && !a.blocked))
    .map(({ id, name }) => ({ id, name, family: brand(id, name) })) ?? []), ...[...profiles].filter(([id, profile]) => id !== platformId && !inLibrary(profile))
    .map(([id, profile]) => {
      const name = info?.sources.find(s => s.id === id)?.name ?? profile.route.displayName
      return { id, name, family: brand(id, name) }
    })].sort((a, b) => Number(b.family.id === 'openai') - Number(a.family.id === 'openai') ||
      a.family.name.localeCompare(b.family.name) || a.family.entries.indexOf(a.id) - b.family.entries.indexOf(b.id))
  if (!hasPlan) choices.unshift({ id: planId, name: t('chatgpt'), family: brand(planId, t('chatgpt')) })
  const needle = query.toLowerCase().trim()
  const shown = choices.filter(({ id, name, family }) =>
    [id, name, family.name, caption(id, name)].some(label => label.toLowerCase().includes(needle)))
  const title = managed ? managed.name : chat ? t('chatgpt') : row || draft ? (draft ?? row)!.route.displayName
    : target === '' ? t('customService') : t('addService')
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
      <h2>{title}</h2>
      <button type="button" disabled={busy} aria-label={t('close')} onClick={dismiss}>×</button>
    </div>
    {target === undefined ? <>
      <div className="ov-search">
        <label><input type="search" placeholder={t('findService')} aria-label={t('findService')}
          value={query} onChange={e => search(e.target.value)} /></label>
      </div>
      <div className="ov-options">
        {pi && options.protocols.length > 0 && !needle &&
          <button type="button" data-add="custom" onClick={() => select('')}><b>+</b>{t('customService')}</button>}
        {shown.map(({ id, name, family }) => <button data-add={id} type="button" key={id}
          onClick={() => { edit(profiles.get(id)); select(id) }}>
          <ProviderIcon id={family.id} name={family.name} />
          <span><strong>{family.name}</strong>
            {family.name !== caption(id, name) && <small>{caption(id, name)}</small>}
          </span>
          <span aria-hidden="true">›</span>
        </button>)}
      </div>
      {!shown.length && needle && <p>{t('noResults')}</p>}
    </> : managed ? <form onSubmit={async e => {
      e.preventDefault()
      if (busy || !label.trim() || (managed.key && !key.trim())) return
      lock(true)
      fail(false)
      try {
        const pending = accounts({ action: 'add', provider: managed.id, binding: managed.binding,
          label, key: managed.key ? key : undefined })
        setKey('')
        await pending
        done(managed.id)
      } catch { fail(true) }
      finally { lock(false) }
    }}>
      <p>{managed.endpoint}</p>
      <p>{t(managed.oauth ? 'serviceLogin' : 'serviceKey')}</p>
      <div className="ov-actions">
        <input aria-label={t('accountLabel')} autoComplete="off" placeholder={t('accountLabel')} value={label}
          onChange={e => setLabel(e.target.value)} required maxLength={48} disabled={busy} />
        {managed.key && <input type="password" autoComplete="off" aria-label={t('accountKey')} required
          placeholder={t('accountKey')} value={key} onChange={e => setKey(e.target.value)} disabled={busy} />}
        <button className="ov-primary" type="submit" disabled={busy || !label.trim() || (managed.key && !key.trim())}>
          {t('addAccount')}</button>
      </div>
      {failed && <p role="alert">{t('accountFail')}</p>}
    </form> : chat ? <AccountControls t={t} plan={plan} />
      : <ProviderEditor {...props} {...options} pi={pi} row={draft} busy={busy} lock={lock} />}
  </dialog>
}
