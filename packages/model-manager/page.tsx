import { useCallback, useEffect, useRef, useState } from 'react'
import { section } from '../core/catalog.ts'
import { groupsFor, type Directory } from '../harness/directory.ts'
import { MediaManager } from './media.tsx'
import { readSettings, setContextWindow, setDefault, setMediaModel, setModel } from '../harness/settings.ts'
import type { Translate } from './locales.ts'
import { AccountControls, planProvider, usePlan } from './plan.tsx'
import { planId } from '../provider-chatgpt/contracts.ts'
import { piNamespace, readProfiles, type Profile, type ModelRemote, type SettingsSchema } from '../harness/providers.ts'
import { ModelCatalog } from './catalog.tsx'
import { Details } from './details.tsx'
import { Accounts, accounts, OriginalName } from './accounts.tsx'
import { codexId, goSupplementId, type AccountDirectory } from '../accounts/contracts.ts'
import { brand, brandsFor, configuredGroups, type Service } from './brands.ts'
import { Providers } from './providers.tsx'
import { Auxiliary } from './auxiliary.tsx'
import { ProviderIcon } from './icon.tsx'
import { AccountUsage } from './usage.tsx'
import type { ModelWorkspace } from './navigation.ts'
import styles from './styles.css'

type Panel = 'library' | 'catalog' | 'media' | 'accounts' | 'auxiliary'
interface Props {
  t: Translate
  remote: ModelRemote
  schema: SettingsSchema
  lifetime: AbortSignal
  close(): void
  workspace: ModelWorkspace
}

const panelKey = section + '/panel'
function initialPanel(): Panel {
  try {
    const panel = sessionStorage.getItem(panelKey)
    return panel === 'accounts' || panel === 'catalog' || panel === 'media' || panel === 'auxiliary' ? panel : 'library'
  }
  catch { return 'library' }
}

function Chevron({ open }: { open: boolean }) {
  return <svg className="ov-chevron" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <path d={open ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5'} fill="none" stroke="currentColor" strokeWidth="1.5" />
  </svg>
}

export function ModelPage({ remote, t, lifetime, schema, workspace, close }: Props) {
  const plan = usePlan()
  const [target] = useState(() => workspace.target)
  const initial = target ? { brand: brand(target.service, target.service).id, service: target.service,
    account: target.selection.provider } : workspace.last
  // A host provider refresh can remount this slot during browser authorization.
  // 宿主刷新供应商时可能重挂设置页。只保留页签导航，不在组件外保存密钥或表单。
  const [panel, show] = useState<Panel>(() => target ? 'library' : initialPanel())
  function setPanel(next: Panel) {
    toolbar.current?.parentElement?.scrollIntoView({ block: 'start' })
    try {
      sessionStorage.setItem(panelKey, next)
    } catch { /* The panel also works with browser storage disabled. */ }
    show(next)
    setSaved('')
  }
  const browsing = panel !== 'library'
  const [view, setView] = useState<Awaited<ReturnType<typeof readSettings>>>()
  const [profiles, setProfiles] = useState(new Map<string, Profile>())
  const [dialog, setDialog] = useState<{ initial?: Profile }>()
  const [directory, setDirectory] = useState<Directory>()
  const [error, setError] = useState('')
  const [writeError, setWriteError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState(initial?.brand ?? '')
  const [service, setService] = useState(initial?.service ?? '')
  const [account, setAccount] = useState(initial?.account ?? '')
  useEffect(() => {
    if (target) {
      workspace.target = undefined
      try { sessionStorage.removeItem(panelKey) } catch { /* Optional storage. */ }
    }
  }, [workspace, target])
  useEffect(() => {
    workspace.last = { brand: filter, service, account }
  }, [workspace, filter, service, account])
  const [info, setInfo] = useState<AccountDirectory>()
  const [selected, setSelected] = useState('')
  const mounted = useRef(false)
  const toolbar = useRef<HTMLElement>(null)
  const generation = useRef(0)
  const reload = useCallback(async () => {
    if (lifetime.aborted || !mounted.current) return
    const request = ++generation.current
    try {
      // Remote service lookup can throw synchronously when Harness replaces the settings context.
      // 宿主重建设置时，访问失效的服务会同步抛错。两个操作都转成受 Promise.all 监管的任务。
      const [[next, rows], catalog, available] = await Promise.all([
        readSettings(remote).then(async state => [state, await readProfiles(remote, state.namespaces)] as const),
        (async () => remote.models.catalog())(), accounts().catch(() => undefined),
      ])
      if (lifetime.aborted || request !== generation.current) return
      setInfo(available)
      setProfiles(rows)
      setView(next)
      // Keep account and configuration repair available even when discovery is down.
      // 模型发现失败时，用户仍能编辑服务、修复密钥，不生成可用模型。
      setDirectory(catalog.ok ? catalog.value : { groups: [], failures: [], default: { provider: '', model: '' } })
      setError(catalog.ok ? '' : catalog.error.message)
    } catch (reason) {
      if (!lifetime.aborted && request === generation.current) {
        setView(undefined)
        setDirectory(undefined)
        setError(String(reason))
      }
    }
  }, [remote, lifetime])

  const refreshPlan = plan.run
  useEffect(() => {
    if (lifetime.aborted) return
    mounted.current = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      if (lifetime.aborted || !mounted.current) return
      clearTimeout(timer)
      timer = setTimeout(() => void reload(), 60)
    }
    const off = [
      remote.$on('settings/document-updated', refresh),
      remote.$on('llm/adapters-updated', refresh),
      remote.$on('llm/models-updated', () => {
        void refreshPlan('status')
        refresh()
      }),
      remote.$on('credentials/record-updated', refresh),
      remote.$on('credentials/reference-updated', refresh),
    ]
    void reload()
    return () => {
      mounted.current = false
      generation.current++
      clearTimeout(timer)
      for (const dispose of off) dispose()
    }
  }, [lifetime, remote, reload, refreshPlan])

  async function write(operation: () => Promise<unknown>, message = '') {
    if (lifetime.aborted || !mounted.current || !view?.writable || busy) return
    setBusy(true)
    setSaved('')
    setWriteError('')
    try {
      await operation()
      if (lifetime.aborted || !mounted.current) return
      await reload()
      setSaved(message)
    } catch (reason) {
      if (lifetime.aborted || !mounted.current) return
      // Refresh a stale revision without replaying a user's change against a different model.
      // 冲突时只刷新，不能把旧选择自动重放到已变化的目录上。
      await reload()
      setWriteError(String(reason))
    } finally { setBusy(false) }
  }

  const managed = info?.accounts.flatMap(row => {
    const source = info.sources.find(s => s.id === row.provider)
    if (!row.ready || row.blocked || !source?.managed || !source.models?.length) return []
    return [{ id: row.id, name: source.name, models: source.models.map(m => ({ ...m, description: m.id })) }]
  }) ?? []
  const groups = directory && view ? groupsFor(directory, [planProvider(plan.status), ...managed], view) : []
  const hasPlan = !!(plan.status?.signedIn || plan.status?.registrations.length || plan.status?.problem === 'storage')
  const configured = configuredGroups(groups, profiles, hasPlan)
  const brands = brandsFor(configured, info, query, caption)
  const active = brands.find(b => b.id === filter) ?? brands[0]
  const entry = active?.services.find(e => e.id === service) ?? active?.services[0]
  const current = entry?.routes.find(r => r.group.id === account) ?? entry?.routes[0]
  const group = current?.group
  const base = entry && info?.sources.find(s => s.id === (entry.id === goSupplementId ? 'opencode-go' : entry.id))
  const profile = group && profiles.get(group.id)
  const pi = view?.namespaces.find(n => n.ns === piNamespace)
  const auxiliary = view?.namespaces.find(n => n.ns === 'auxiliary-model')
  const isPlan = group?.id === planId
  function caption(s: Pick<Service, 'id' | 'name'>) {
    if (s.id === planId) return t('chatgpt')
    if (s.id === 'openai') return 'API'
    if (s.id === codexId) return t('codex')
    return s.name
  }
  function choose(id: string, next = '', alias = '') {
    toolbar.current?.parentElement?.scrollIntoView({ block: 'start' })
    setFilter(id)
    setService(next)
    setAccount(alias)
    setSelected('')
    setSaved('')
  }
  const hiddenDefault = groups.some(group => group.models.some(row => row.isDefault && !row.visible))
  const reset = () => { choose(''); setQuery('') }
  function finish(id?: string, keyError?: boolean) {
    setDialog(undefined)
    setWriteError(keyError ? t('credentialFailure') : '')
    if (id) {
      setQuery('')
      choose(brand(id, id).id, id, id)
      if (id === 'open-design-account') setPanel('accounts')
      if (!keyError && id !== planId) setSaved(t('serviceSaved'))
    } else reset()
    void reload()
  }
  return <section className="ov-models" aria-busy={busy} data-openvulcan={section}>
    <style>{styles}</style>
    <header className="ov-toolbar" ref={toolbar}>
      <button type="button" className="ov-return" onClick={close}>
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M7 3 2 8l5 5M2 8h12" /></svg>{t('returnToChat')}
      </button>
      <nav aria-label={t('nav')}>
        {([['library', 'title'], ['accounts', 'accounts'], ['media', 'mediaManager'],
          ['auxiliary', 'auxiliary'], ['catalog', 'directory']] as const).map(([id, label]) =>
          (id !== 'auxiliary' || auxiliary) && <button key={id} type="button"
            aria-current={panel === id ? 'page' : undefined} onClick={() => setPanel(id)}>{t(label)}</button>)}
      </nav>
    </header>
    {panel === 'auxiliary' && directory && auxiliary && <Auxiliary t={t} remote={remote} directory={directory}
      ns={auxiliary} disabled={busy || !view?.writable} write={write} />}
    {panel === 'accounts' && view && <Accounts t={t} writable={view.writable} initial={base?.id}
      configured={new Set(configured.map(g => g.id))} saved={setInfo} />}
    {panel === 'media' && view && <MediaManager t={t} view={view} busy={busy}
      speech={view.namespaces.find(n => n.ns === 'text-to-speech')}
      selectSpeaker={(ns, value) => write(async () => {
        const result = await remote.settings.mutate(ns.ns, [{ op: 'set', path: ['defaultProvider'], value }], ns.revision)
        if (!result.ok) throw new Error(result.error.message)
      })}
      toggle={(key, value) => write(() => setMediaModel(remote, view, key, value))} />}
    {panel === 'catalog' && <ModelCatalog accounts={info} remote={remote} t={t} groups={groups} reload={reload}
      writable={!!view?.writable && !busy}
      enable={key => write(() => setModel(remote, view!, key, true))} />}
    {(error || writeError) && <p role="alert">{error || writeError} <button type="button"
      onClick={() => { setWriteError(''); void reload() }}>{t('retry')}</button></p>}
    {directory?.failures.map(failure => <p role="alert" key={failure.id}>{failure.name} · {failure.message}</p>)}
    {!view && !error && <p>{t('loading')}</p>}
    {view && !view.writable && <p>{t('readonly')}</p>}
    {hiddenDefault && <p role="alert">{t('unavailableDefault')}</p>}
    {saved && !error && !hiddenDefault && <p role="status">{saved}</p>}
    {directory?.default.provider === 'openvulcan-mock' && <p role="alert">{t('retired')}</p>}
    {!browsing && view && directory && <div className="ov-library">
      <aside>
        <button type="button" className="ov-add" disabled={!view.writable || busy}
          onClick={() => setDialog({})}><span aria-hidden="true">＋</span>{t('addService')}</button>
        <div className="ov-search">
          <label>
            <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <circle cx="8.5" cy="8.5" r="5.8" /><path d="m13 13 4.5 4.5" />
            </svg>
            <input type="search" value={query} placeholder={t('search')} aria-label={t('search')}
              onChange={event => { setQuery(event.target.value); setSelected('') }} />
          </label>
        </div>
        <nav aria-label={t('switchTo')}>
          {brands.map(b => <button key={b.id} type="button" data-brand={b.id}
            aria-pressed={b.id === active?.id} onClick={() => choose(b.id)}>
            <ProviderIcon id={b.id} name={b.name} />
            <span>{b.name}</span>
            {b.services.some(s => s.routes.some(r => r.group.models.some(m => m.isDefault))) &&
              <span className="ov-dot" title={t('defaultLabel')} />}
          </button>)}
        </nav>
      </aside>
      {active && entry && group ? <article className="ov-supplier" data-service={entry.id}>
        <div className="ov-head">
          <ProviderIcon id={active.id} name={active.name} size={30} />
          <strong>{active.name}</strong>
          <span className="ov-total">{group.models.filter(m => m.visible && m.available).length} / {group.models.length} {t('enabled')}</span>
        </div>
        <div className="ov-services" role="group" aria-label={t('service')}>
          {active.services.map(s => <button type="button" key={s.id} data-entry={s.id}
            aria-pressed={s.id === entry.id} onClick={() => choose(active.id, s.id)}>
            {s.id === codexId && <ProviderIcon id={s.id} name={s.name} size={18} />}{caption(s)}
          </button>)}
        </div>
        <div className="ov-actions ov-owner">
          {entry.routes.length > 1 ? <label>{t('accountChoice')} <select aria-label={t('accountChoice')} value={group.id}
            onChange={e => choose(active.id, entry.id, e.target.value)}>
            {entry.routes.map(r => <option key={r.group.id} value={r.group.id}>{r.label ?? t('originalAccount')}</option>)}
          </select></label> : <strong>{current?.label ?? t('originalAccount')}</strong>}
          {base && group.id === base.id &&
            <OriginalName key={JSON.stringify([base.binding, base.originalLabel])} source={base} t={t}
              disabled={!view.writable || busy} saved={setInfo} />}
          {base?.endpoint && <small>{base.endpoint}</small>}
          {profile?.credential?.configured && <small className="ov-badge">{t('credentialSaved')}</small>}
          {profile && profile.route.provider !== 'deepseek-account' &&
            <button type="button" disabled={!view.writable || busy}
              onClick={() => setDialog({ initial: profile })}>{t('providers')}</button>}
          {base && <button type="button" onClick={() => setPanel('accounts')}>{t('manage')}</button>}
        </div>
        {isPlan && <AccountControls t={t} plan={plan} />}
        {base?.usage && (!base.managed || info?.accounts.find(a => a.id === group.id)?.ready) && <AccountUsage key={group.id} id={group.id} spec={base.usage}
          namespace={base.usageNamespace} t={t} store={workspace.usage} />}
        {!isPlan && base?.id !== 'tavily' && !group.models.length && <p className="ov-missing">{t('notConfigured')}</p>}
        {group.models.map(row => {
          const expanded = row.key === selected && row.available && row.visible
          const bounds = isPlan ? plan.status?.models.find(model => model.id === row.id)?.window : undefined
          const effort = row.isDefault ? directory.default.reasoningEffort : undefined
          return <div key={row.key} className="ov-item">
            <div className="ov-row">
              <button type="button" className="ov-route" aria-expanded={expanded}
                disabled={!row.visible || !row.available} onClick={() => { setSelected(expanded ? '' : row.key); setSaved('') }}>
                <span><strong>{row.name}</strong>
                  {row.isDefault && <span className="ov-default">{t('defaultLabel')}</span>}
                  {target?.selection.provider === group.id && target.selection.model === row.id &&
                    <span className="ov-current">{t('currentModel')}</span>}
                  <small>{row.id}</small>
                </span>
                {row.visible && row.available ? <Chevron open={expanded} /> :
                  <small>{t(row.visible ? 'inactive' : 'hidden')}</small>}
              </button>
              {row.managed && <button type="button" role="switch" aria-label={row.name} aria-checked={row.visible}
                title={row.isDefault && row.visible ? t('hideDefault') : t('visibility')}
                disabled={busy || !view.writable}
                onClick={() => void write(() => setModel(remote, view, row.key, !row.visible))} />}
            </div>
            {expanded && <Details key={JSON.stringify([row.key, row.isDefault, effort])} t={t}
              catalog={directory} row={row} provider={group.id}
              windowSetting={bounds && {
                bounds, preference: view.windows[row.key], writable: view.writable,
                change: value => void write(() => setContextWindow(remote, view, row.key, bounds, value), t('windowSaved')),
              }}
              effort={effort} editable={view.writable && !!view.defaults} busy={busy}
              onSave={level => void write(() => setDefault(remote, view, group.id, row.id, level), t('saved'))} />}
          </div>
        })}
      </article> : query ? <p>{t('noResults')} <button type="button" onClick={reset}>{t('reset')}</button></p>
        : <p>{t('noProviders')}</p>}
    </div>}
    {dialog && <Providers t={t} remote={remote} info={info} initial={dialog.initial} profiles={profiles}
      hasPlan={hasPlan} plan={plan} pi={pi} schema={schema}
      taken={new Set([...profiles.keys(), ...groups.map(group => group.id), ...info?.sources.map(s => s.id) ?? []])}
      close={() => setDialog(undefined)} done={finish} caption={(id, name) => caption({ id, name })} />}
  </section>
}
