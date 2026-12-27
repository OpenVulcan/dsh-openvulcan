import { useCallback, useEffect, useRef, useState } from 'react'
import { section } from '../core/catalog.ts'
import { groupsFor, readInputs, type Directory, type LibraryRow } from '../harness/directory.ts'
import { MediaManager } from './media.tsx'
import { readSettings, setContextWindow, setDefault, setModel, setModels } from '../harness/settings.ts'
import type { Translate } from './locales.ts'
import { planProvider, usePlan } from './plan.tsx'
import { planId } from '../provider-chatgpt/contracts.ts'
import { piNamespace, readProfiles, type Profile, type ModelRemote, type SettingsSchema } from '../harness/providers.ts'
import { ModelCatalog } from './catalog.tsx'
import { Details } from './details.tsx'
import { AccountCards, accounts } from './accounts.tsx'
import { codexId, goSupplementId, platformId, type AccountSource, type AccountDirectory } from '../accounts/contracts.ts'
import { availableEntries, brand, brandsFor, configuredGroups, type Service } from './brands.ts'
import { Providers } from './providers.tsx'
import { Auxiliary } from './auxiliary.tsx'
import { pickerGroups } from './selector.ts'
import { ProviderIcon } from './icon.tsx'
import type { ModelWorkspace } from './navigation.ts'
import { Modalities } from './modality.tsx'
import { enabled, ModelTable, ProviderRail, PickerView, type Batch } from './library.tsx'
import { useSlidingTabIndicator, useTabStripOverflow } from '../settings/tabstrip.ts'
import styles from './styles.css'
import cards from './vulcan-cards.css'

type Panel = 'library' | 'catalog' | 'media' | 'picker' | 'auxiliary'
interface Props {
  t: Translate
  remote: ModelRemote
  schema: SettingsSchema
  lifetime: AbortSignal
  workspace: ModelWorkspace
}

const panelKey = section + '/panel'
function initialPanel(): Panel {
  try {
    const panel = sessionStorage.getItem(panelKey)
    return panel === 'picker' || panel === 'catalog' || panel === 'media' || panel === 'auxiliary' ? panel : 'library'
  }
  catch { return 'library' }
}

function Chevron({ open }: { open: boolean }) {
  return <svg className="ov-chevron" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <path d={open ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5'} fill="none" stroke="currentColor" strokeWidth="1.5" />
  </svg>
}

export function ModelPage({ remote, t, lifetime, schema, workspace }: Props) {
  const plan = usePlan()
  const [target] = useState(() => workspace.target)
  const initial = target ? { brand: brand(target.service, target.service).id, service: target.service,
    account: target.selection.provider } : workspace.last
  // A host provider refresh can remount this slot during browser authorization.
  // 宿主刷新供应商时可能重挂设置页。只保留页签导航，不在组件外保存密钥或表单。
  const [panel, show] = useState<Panel>(() => target ? 'library' : initialPanel())
  function setPanel(next: Panel) {
    toolbar.current?.closest('.ov-settings-pane')?.scrollTo({ top: 0 })
    try {
      sessionStorage.setItem(panelKey, next)
    } catch { /* The panel also works with browser storage disabled. */ }
    show(next)
    setSaved('')
  }
  const browsing = panel !== 'library'
  const [view, setView] = useState<Awaited<ReturnType<typeof readSettings>>>()
  const [profiles, setProfiles] = useState(new Map<string, Profile>())
  const [dialog, setDialog] = useState<{ initial?: Profile; account?: AccountSource; family?: string }>()
  const [inputs, setInputs] = useState<ReadonlyMap<string, readonly string[]>>()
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
    if (service && account) workspace.selectedAccounts.set(service, account)
  }, [workspace, filter, service, account])
  const [info, setInfo] = useState<AccountDirectory>()
  const [selected, setSelected] = useState('')
  const mounted = useRef(false)
  const toolbar = useRef<HTMLElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const ink = useRef<HTMLSpanElement>(null)
  useTabStripOverflow(strip, true)
  useSlidingTabIndicator(strip, ink, true)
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
      // Optional capabilities must not delay opening or saving the library.
      // 能力标识异步补齐，不阻塞模型库的打开与保存。
      void readInputs(lifetime).then(value => {
        if (!lifetime.aborted && request === generation.current) setInputs(value)
      }).catch(() => {
        if (!lifetime.aborted && request === generation.current) setInputs(undefined)
      })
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

  const [pollFailed, failPoll] = useState(false)
  useEffect(() => {
    if (!info?.challenge || pollFailed) return
    let active = true
    const timer = setTimeout(async () => {
      try {
        const next = await accounts()
        if (!active) return
        setInfo(previous => previous === info ? next : previous)
        if (!next.challenge) void reload()
      } catch { if (active) failPoll(true) }
    }, 1000)
    return () => { active = false; clearTimeout(timer) }
  }, [info, pollFailed, reload])
  function accountSaved(next: AccountDirectory) {
    failPoll(false)
    setInfo(next)
    void reload()
  }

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
    if (!row.ready || row.blocked || !source) return []
    if (row.planModels) return [{ id: row.id, name: source.name, models: row.planModels }]
    if (!source.managed || !source.models?.length) return []
    return [{ id: row.id, name: source.name, models: source.models.map(m => ({ ...m, description: m.id })) }]
  }) ?? []
  const groups = directory && view ? groupsFor(directory, [planProvider(plan.status), ...managed], view, inputs) : []
  const hasPlan = !!(plan.status?.signedIn || plan.status?.registrations.length || plan.status?.problem === 'storage')
  const configured = configuredGroups(groups, profiles, hasPlan)
  const allBrands = brandsFor(configured, info, '', caption)
  const brands = query.trim() ? brandsFor(configured, info, query, caption) : allBrands
  const available = availableEntries(profiles, info, allBrands, t('chatgpt'))
  const active = brands.find(b => b.id === filter) ?? brands[0]
  const entry = active?.services.find(e => e.id === service) ?? active?.services[0]
  const scoped = entry && (entry.id === service && account || workspace.selectedAccounts.get(entry.id))
  const current = entry?.routes.find(r => r.group.id === scoped) ?? entry?.routes[0]
  const group = current?.group
  const base = entry && info?.sources.find(s => s.id === (entry.id === goSupplementId ? 'opencode-go' : entry.id))
  const profile = entry && profiles.get(entry.id)
  const pi = view?.namespaces.find(n => n.ns === piNamespace)
  const auxiliary = view?.namespaces.find(n => n.ns === 'auxiliary-model')
  const isPlan = entry?.id === planId
  const planModels = group?.id === planId ? plan.status?.models : info?.accounts.find(a => a.id === group?.id)?.planModels
  function caption(s: Pick<Service, 'id' | 'name'>) {
    if (s.id === planId) return t('chatgpt')
    if (s.id === 'openai') return 'OpenAI API'
    if (s.id === codexId) return t('codex')
    switch (s.id) {
      case 'stepfun-plan-cn': return 'Step Plan · ' + t('china')
      case 'stepfun-plan-global': return 'Step Plan · ' + t('global')
      case 'stepfun-cn': return 'StepFun API · ' + t('china')
      case 'stepfun-global': return 'StepFun API · ' + t('global')
      case 'minimax': return 'MiniMax · ' + t('global')
      case 'minimax-cn': return 'MiniMax · ' + t('china')
      default: return s.name
    }
  }
  function choose(id: string, next = '', alias = '') {
    toolbar.current?.closest('.ov-settings-pane')?.scrollTo({ top: 0 })
    toolbar.current?.parentElement?.querySelector('.vk-ms-main')?.scrollTo({ top: 0 })
    setFilter(id)
    setService(next)
    selectAccount(next, alias)
  }
  function selectAccount(entryId: string, id: string) {
    if (id) workspace.selectedAccounts.set(entryId, id)
    setAccount(id || workspace.selectedAccounts.get(entryId) || '')
    setSelected('')
    setSaved('')
  }
  const hiddenDefault = groups.some(group => group.models.some(row => row.isDefault && (!row.visible || row.accountEnabled === false)))
  const reset = () => { choose(''); setQuery('') }
  function finish(id?: string, keyError?: boolean, account?: string) {
    setDialog(undefined)
    setWriteError(keyError ? t('credentialFailure') : '')
    if (id) {
      setQuery('')
      choose(brand(id, id).id, id, account ?? id)
      if (!keyError && id !== planId && !account) setSaved(t('serviceSaved'))
    } else reset()
    void reload()
  }
  const batchFor = (field: 'models' | 'mediaModels'): Batch => ({
    locked: busy || !view?.writable,
    apply(keys, value, done) {
      if (!view) return
      void write(async () => {
        await setModels(remote, view, keys, value, field)
        done?.()
      })
    },
  })
  const batch = batchFor('models')
  function toggle(row: LibraryRow) {
    return <button type="button" role="switch" className="vk-switch" data-state={row.visible ? 'checked' : 'unchecked'}
      aria-label={row.name} aria-checked={row.visible} title={row.isDefault && row.visible ? t('hideDefault') : t('visibility')}
      disabled={busy || !view?.writable || row.accountEnabled === false}
      onClick={() => void write(() => setModel(remote, view!, row.key, !row.visible))} />
  }
  return <section className="ov-models vk-ms-page" data-panel={panel} aria-busy={busy} data-openvulcan={section}>
    <style>{styles}</style>
    <style>{cards}</style>
    <header className="ov-toolbar vk-page-tabs" ref={toolbar}>
      <div className="vk-tabstrip" ref={strip}>
        <nav className="vk-dir-list" aria-label={t('nav')}>
          {([['library', 'title'], ['picker', 'picker'], ['media', 'mediaManager'],
            ['auxiliary', 'auxiliary'], ['catalog', 'directory']] as const).map(([id, label]) =>
            (id !== 'auxiliary' || auxiliary) && <button key={id} type="button" className="vk-dir-row"
              aria-current={panel === id ? 'page' : undefined} onClick={() => setPanel(id)}>{t(label)}</button>)}
        </nav>
        <span aria-hidden="true" className="vk-tabstrip-ink" ref={ink} />
      </div>
    </header>
    {panel === 'auxiliary' && directory && view && auxiliary && <Auxiliary t={t} remote={remote} directory={directory}
      groups={pickerGroups(directory.groups, view.models, info, view.modelAccounts)} inputs={inputs}
      ns={auxiliary} disabled={busy || !view.writable} write={write} />}
    {panel === 'picker' && view && <PickerView t={t} batch={batch} brands={brandsFor(configured, info, '')} caption={caption}
      choose={(id, route, account) => {
        setQuery('')
        choose(id, route, account)
        setPanel('library')
      }} toggle={toggle} />}
    {pollFailed && <p role="alert">{t('accountFail')} <button type="button"
      onClick={() => failPoll(false)}>{t('retry')}</button></p>}
    {panel === 'media' && view && <MediaManager t={t} view={view} busy={busy}
      speech={view.namespaces.find(n => n.ns === 'text-to-speech')}
      selectSpeaker={(ns, value) => write(async () => {
        const result = await remote.settings.mutate(ns.ns, [{ op: 'set', path: ['defaultProvider'], value }], ns.revision)
        if (!result.ok) throw new Error(result.error.message)
      })}
      batch={batchFor('mediaModels')} />}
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
    {!browsing && view && directory && <div className="ov-library vk-ms-shell">
      <div className="vk-ms-body">
        <ProviderRail t={t} brands={brands} active={active} choose={choose} query={query}
          disabled={!view.writable || busy} add={() => setDialog({})}
          search={value => { setQuery(value); setSelected('') }} />
        {active && entry && group ? <article className="ov-supplier vk-ms-main" data-service={entry.id}>
          <div className="ov-head vk-ms-head vk-ms-head-title">
            <ProviderIcon id={active.id} name={active.name} size={30} />
            <h2>{active.name}</h2>
            <span className="ov-total">{group.models.filter(enabled).length} / {group.models.length} {t('enabled')}</span>
          </div>
          <div className="ov-services vk-ms-scope" role="group" aria-label={t('brandScope')}>
            <small>{t('brandScope')}</small>
            {active.services.map(s => <button type="button" key={s.id} className="vk-ms-tag-chip" data-entry={s.id}
              aria-pressed={s.id === entry.id} onClick={() => choose(active.id, s.id)}>
              {s.id === codexId && <ProviderIcon id={s.id} name={s.name} size={18} />}{caption(s)} <span className="ov-entry-count">{s.routes.length}</span>
            </button>)}
            {available.some(option => option.family.id === active.id) &&
              <button type="button" className="ov-add-service" disabled={!view.writable || busy}
                onClick={() => setDialog({ family: active.id })}><span aria-hidden="true">＋ </span>{t('addEntry')}</button>}
          </div>
          <div className="vk-ms-section-bar ov-account-heading">
            <h3 className="vk-ms-section-title">{t('accountChoice')} <small>{entry.routes.length}</small></h3>
            <div className="ov-actions vk-ms-head-actions">
              {profile && profile.route.provider !== platformId &&
                <button type="button" disabled={!view.writable || busy}
                  onClick={() => setDialog({ initial: profile })}>{t('providers')}</button>}
              {base && <button type="button" className="ov-primary" disabled={!view.writable || busy}
                onClick={() => setDialog({ account: base })}><span aria-hidden="true">＋ </span>{t('addAccount')}</button>}
            </div>
          </div>
          <AccountCards entry={entry} info={info} base={base} current={group.id} disabled={busy || !view.writable}
            title={caption(entry)} profile={profile} remote={remote} reload={reload} plan={plan} t={t} workspace={workspace}
            saved={accountSaved} flags={view.modelAccounts}
            toggle={(id, value) => void write(() => setModel(remote, view, id, value, 'modelAccounts'))}
            choose={id => {
              setFilter(active.id)
              setService(entry.id)
              selectAccount(entry.id, id)
            }} />
          {!isPlan && base?.id !== 'tavily' && !group.models.length && <p className="ov-missing">{t('notConfigured')}</p>}
          {(group.models.length > 0 || entry.routes.length > 1) && <ModelTable key={entry.id} t={t} models={group.models}
            batch={batch} scopeKey={JSON.stringify([group.id, query])}
            scope={entry.routes.length > 1 && <div className="ov-services vk-ms-scope" role="group" aria-label={t('accountScope')}>
              <small>{t('accountScope')}</small>
              {entry.routes.map(({ group: route, label }) => <button type="button" key={route.id} className="vk-ms-tag-chip"
                data-scope={route.id} aria-pressed={route.id === group.id} onClick={() => {
                  setFilter(active.id)
                  setService(entry.id)
                  selectAccount(entry.id, route.id)
                }}>
                {label ?? t('originalAccount')} · {route.models.filter(enabled).length}</button>)}
            </div>}>{(row, checkbox, picked) => {
            const expanded = row.key === selected && enabled(row)
            const bounds = isPlan ? planModels?.find(model => model.id === row.id)?.window : undefined
            const effort = row.isDefault ? directory.default.reasoningEffort : undefined
            return <div key={row.key} className="ov-item">
              <div className="ov-row vk-mcat-catalog-row" data-selected={picked || undefined}>
                {checkbox}
                <button type="button" className="ov-route" aria-expanded={expanded}
                  disabled={!enabled(row)} onClick={() => { setSelected(expanded ? '' : row.key); setSaved('') }}>
                  <span><strong>{row.name}</strong>
                    {row.isDefault && <span className="ov-default">{t('defaultLabel')}</span>}
                    {target?.selection.provider === group.id && target.selection.model === row.id &&
                      <span className="ov-current">{t('currentModel')}</span>}
                    <small className="vk-mcat-id">{row.id}</small>
                  </span>
                  <Modalities row={row} t={t} />
                  {enabled(row) && <Chevron open={expanded} />}
                </button>
                <small className="ov-model-state" data-enabled={enabled(row)}>
                  {t(row.accountEnabled === false ? 'accountOff' : !row.visible ? 'hidden' : row.available ? 'filterActive' : 'inactive')}
                </small>
                {toggle(row)}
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
          }}</ModelTable>}
        </article> : query ? <p>{t('noResults')} <button type="button" onClick={reset}>{t('reset')}</button></p>
          : <p>{t('noProviders')}</p>}
      </div>
    </div>}
    {dialog && <Providers t={t} remote={remote} info={info} initial={dialog.initial} profiles={profiles}
      account={dialog.account} family={dialog.family} available={available} plan={plan} pi={pi} schema={schema}
      taken={new Set([...profiles.keys(), ...groups.map(group => group.id), ...info?.sources.map(s => s.id) ?? []])}
      close={() => setDialog(undefined)} done={finish} caption={(id, name) => caption({ id, name })} />}
  </section>
}
