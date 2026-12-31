import type { Thresholds } from '../core/thresholds.ts'
import { ThresholdSettings, writeThreshold } from './threshold-settings.tsx'
import { detectionEntries, type DetectionLink } from '../detection/client.ts'
import { TestDialog, type Selection } from '../detection/page.tsx'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { section } from '../core/catalog.ts'
import { groupsFor, type Directory, type LibraryRow, type ModelLibrary } from '../harness/directory.ts'
import type { MediaNode } from './media-tree.ts'
import { MediaLoading } from './media-loading.tsx'
import { EntryMedia, MediaManager } from './media.tsx'
import { designCredits } from '../media/design-plans.ts'
import { savedLevel } from './levels.ts'
import { readSettings, selectMedia, setContextWindow, setDefault, setModel, setModels, setProviderOrder } from '../harness/settings.ts'
import type { Translate } from './locales.ts'
import { planProvider, usePlan } from './plan.tsx'
import { planId } from '../provider-chatgpt/contracts.ts'
import { commitModel, nativeTarget, serviceTarget } from '../harness/model-options.ts'
import { piNamespace, profileOptions, readProfiles, type Profile, type ModelRemote, type SettingsSchema } from '../harness/providers.ts'
import { ModelCatalog } from './catalog.tsx'
import { catalogPath } from '../model-catalog/routes.ts'
import { AdditionalModels } from './additions.tsx'
import { addedModels, saveAdditions } from '../harness/additions.ts'
import { Details } from './details.tsx'
import { AccountCards, accounts } from './accounts.tsx'
import { serviceLevels, codexId, accountRouteIds, originalAccountId, platformId, directSettings, type DirectInput, type AccountSource, type AccountDirectory } from '../accounts/contracts.ts'
import { availableEntries, brand, brandsFor, configuredGroups, moveProvider, providerRail, type Service } from './brands.ts'
import { accountFirst, Providers } from './providers.tsx'
import { Auxiliary } from './auxiliary.tsx'
import { UtilityModels } from './utility-models.tsx'
import type { UtilityTarget } from '../media/utilities.ts'
import type { SpeedPreference } from '../provider-chatgpt/contracts.ts'
import { pickerGroups } from './selector.ts'
import { ProviderIcon } from './icon.tsx'
import type { ModelWorkspace } from './navigation.ts'
import { Modalities } from './modality.tsx'
import { enabled, ModelTable, ProviderRail, PickerView, type Batch } from './library.tsx'
import { SettingsTabs } from '../settings/tabs.tsx'
import styles from './styles.css'

type Panel = 'thresholds' | 'library' | 'catalog' | 'media' | 'picker' | 'auxiliary'
interface Props {
  detection: DetectionLink
  t: Translate
  webText: import('./web-providers.tsx').WebText
  remote: ModelRemote
  schema: SettingsSchema
  lifetime: AbortSignal
  workspace: ModelWorkspace
}

const panelKey = section + '/panel'
function initialPanel(): Panel {
  try {
    const panel = sessionStorage.getItem(panelKey)
    return panel === 'thresholds' || panel === 'picker' || panel === 'catalog' || panel === 'media' || panel === 'auxiliary' ? panel : 'library'
  }
  catch { return 'library' }
}

function Chevron({ open }: { open: boolean }) {
  return <svg className="ov-chevron" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <path d={open ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5'} fill="none" stroke="currentColor" strokeWidth="1.5" />
  </svg>
}

export function ModelPage({ remote, t, webText, lifetime, schema, workspace, detection }: Props) {
  const detect = useSyncExternalStore(detection.subscribe, detection.snapshot)
  const [testing, test] = useState<Selection>()
  const plan = usePlan()
  const [target] = useState(() => workspace.target)
  const initial = target ? { brand: brand(target.service, target.service).id, service: target.service,
    account: target.selection.provider === target.service ? target.service : originalAccountId(target.selection.provider) } : workspace.last
  // A host provider refresh can remount this slot during browser authorization.
  // 宿主刷新供应商时可能重挂设置页。只保留页签导航，不在组件外保存密钥或表单。
  const [panel, show] = useState<Panel>(() => target ? 'library' : initialPanel())
  const [mediaTarget, setMediaTarget] = useState<MediaNode>()
  function setPanel(next: Panel, media?: MediaNode) {
    setMediaTarget(media)
    toolbar.current?.closest('.ov-settings-pane')?.scrollTo({ top: 0 })
    try {
      sessionStorage.setItem(panelKey, next)
    } catch { /* The panel also works with browser storage disabled. */ }
    show(next)
    setSaved('')
  }
  useEffect(() => {
    if (!detect) test(undefined)
  }, [detect])
  const browsing = panel !== 'library'
  const [view, setView] = useState<Awaited<ReturnType<typeof readSettings>>>()
  const [profiles, setProfiles] = useState(new Map<string, Profile>())
  const [dialog, setDialog] = useState<{ initial?: Profile; account?: AccountSource; family?: string }>()
  const [library, setLibrary] = useState<ModelLibrary>()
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
  const generation = useRef(0)
  const [reading, setReading] = useState(false)
  const [preview, setPreview] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const reload = useCallback(async (reuse = false, opening = false) => {
    if (lifetime.aborted || !mounted.current) return
    const request = ++generation.current
    setReading(true)
    const accountGeneration = workspace.usage.generation()
    try {
      const [[next, rows], [catalog, listing], available] = await Promise.all([
        readSettings(remote).then(async state => {
          if (!lifetime.aborted && request === generation.current) workspace.media.configure(state.namespaces)
          const profiles = await readProfiles(remote, state.namespaces)
          // Show the host's existing selection immediately. Do not grant write or
          // test access from a partial picker view or reuse a login challenge.
          // 用宿主现有选模数据先显示列表，首屏预览不开放写入、检测或复用登录挑战。
          if (opening && !lifetime.aborted && request === generation.current) {
            const saved = workspace.preview?.()
            if (saved?.directory && saved.info) {
              setPreview(true)
              setProfiles(profiles)
              setView({ ...state, writable: false })
              setDirectory(saved.directory)
              setInfo(saved.info)
            }
          }
          return [state, profiles] as const
        }),
        workspace.listing.read(remote, lifetime, reuse), accounts().catch(() => undefined),
      ])
      if (lifetime.aborted || request !== generation.current) return
      setPreview(false)
      setLibrary(listing)
      setInfo(available)
      if (available) workspace.recoverPicker?.(available, accountGeneration)
      setProfiles(rows)
      setView(next)
      // Keep account and configuration repair available even when discovery is down.
      // 模型发现失败时，用户仍能编辑服务、修复密钥，不生成可用模型。
      setDirectory(catalog.ok ? catalog.value : { groups: [], failures: [], default: { provider: '', model: '' } })
      setError(catalog.ok ? '' : catalog.error.message)
    } catch (reason) {
      if (!lifetime.aborted && request === generation.current) {
        setPreview(false)
        setView(undefined)
        setDirectory(undefined)
        setError(String(reason))
      }
    } finally {
      if (request === generation.current && !lifetime.aborted) setReading(false)
    }
  }, [remote, lifetime, workspace])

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
    const off = workspace.listing.subscribe(modelsChanged => {
      if (lifetime.aborted || !mounted.current) return
      generation.current++
      if (modelsChanged) void refreshPlan('status')
      clearTimeout(timer)
      timer = setTimeout(() => void reload(true), 60)
    })
    void reload(true, true)
    return () => {
      mounted.current = false
      generation.current++
      clearTimeout(timer)
      off()
    }
  }, [lifetime, workspace, reload, refreshPlan])

  async function refreshModels() {
    if (refreshing || busy || reading) return
    setRefreshing(true)
    setWriteError('')
    try {
      const error = view?.writable && (await accounts({ action: 'refresh-models' })).failed
      if (error) setWriteError(t('catalogError'))
      await reload()
    } catch {
      setWriteError(t('requestFailed'))
    } finally { setRefreshing(false) }
  }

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

  const { groups, configured, allBrands } = useMemo(() => {
    const managed = info?.accounts.flatMap(row => {
      const source = info.sources.find(s => s.id === row.provider)
      if (!row.ready || row.blocked || !source) return []
      if (row.planModels) return [{ id: row.id, name: source.name, models: row.planModels }]
      if (!source.managed || !source.models?.length) return []
      const offered = row.offeredModels && new Set(row.offeredModels)
      const models = offered ? source.models.filter(m => offered.has(m.id)) : source.models
      return [{ id: row.id, name: source.name, models: models.map(m => ({ ...m, description: m.id })) }]
    }) ?? []
    const groups = directory && view ? groupsFor(directory, [planProvider(plan.status), ...managed], view, library, info) : []
    const hasPlan = !!(plan.status?.signedIn || plan.status?.registrations.length || plan.status?.problem === 'storage')
    const configured = configuredGroups(groups, profiles, hasPlan)
    const allBrands = brandsFor(configured, info, '', caption)
    return { groups, configured, allBrands }
  }, [directory, view, library, info, profiles, plan.status, t])
  const [sorting, setSorting] = useState<string[]>()
  const visibleBrands = query.trim() ? brandsFor(configured, info, query, caption) : allBrands
  const { brands, order } = providerRail(allBrands, visibleBrands, sorting ?? view?.providerOrder)
  const available = availableEntries(profiles, info, allBrands, t('chatgpt'))
  const active = brands.find(b => b.id === filter) ?? brands[0]
  const entry = active?.services.find(e => e.id === service) ?? active?.services[0]
  const entryId = entry?.id ?? ''
  const [editingService, setEditingService] = useState('')
  const entryRoutes = allBrands.find(b => b.id === active?.id)?.services.find(s => s.id === entry?.id)?.routes
  const serviceRows = entryId && editingService === entryId ? [...new Map(entryRoutes?.flatMap(r => r.group.models.map(row => {
    const key = entryId + '/' + row.id
    return [key, { ...row, key, accountEnabled: true, available: true, serviceHidden: false,
      visible: view?.selectorServices?.[key] !== false }] as const
  }))).values()] : []
  const scoped = entry && (entry.id === service && account || workspace.selectedAccounts.get(entry.id))
  const current = entry?.routes.find(r => r.group.id === scoped) ?? entry?.routes[0]
  const group = current?.group
  // Keep the full union for entry settings. Only admitted models belong to account controls.
  // 入口设置保留全部账号的并集，账号列表只展示入口允许的模型。
  const accountModels = group?.models.filter(row => !row.serviceHidden) ?? []
  const base = entry && info?.sources.find(s => s.id === entry.id)
  const credits = base?.credits
  const profile = entry && profiles.get(entry.id)
  const pi = view?.namespaces.find(n => n.ns === piNamespace)
  const control = view?.namespaces.find(n => n.ns === section)
  type InputField = typeof directSettings[DirectInput]
  const choices = control?.value as Partial<Record<InputField, Record<string, boolean>>> & {
    mediaAccountChoices?: Record<string, string>; utilityModels?: Record<string, UtilityTarget>
    responseSpeeds?: Record<string, SpeedPreference> } | undefined
  function chooseTarget(field: 'mediaAccountChoices' | 'utilityModels' | 'responseSpeeds' | InputField, key: string, value?: UtilityTarget | SpeedPreference | string | boolean) {
    if (!control) return
    void write(async () => {
      const path = [field, key]
      const result = await remote.settings.mutate(section, [value ? { op: 'set', path, value } : { op: 'unset', path }], control.revision)
      if (!result.ok) throw new Error(result.error.message)
    })
  }
  const customOrder = control?.user && typeof control.user === 'object' && Object.hasOwn(control.user, 'providerOrder')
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
  function reorder(from: string, to: string, after: boolean) {
    const next = moveProvider(order, brands, from, to, after)
    if (next) saveOrder(next)
  }
  function saveOrder(next?: string[]) {
    if (!view?.writable || busy) return
    // Pin the implicit first selection while the first row moves.
    // 首次打开时选择可能来自首行，拖动前固定当前供应商。
    if (active) setFilter(active.id)
    setSorting(next)
    void write(() => setProviderOrder(remote, view, next)).finally(() => setSorting(undefined))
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
  const hiddenDefault = groups.some(group => group.models.some(row => row.isDefault && (row.serviceHidden || !row.visible || row.accountEnabled === false)))
  const reset = () => { choose(''); setQuery('') }
  function finish(id?: string, keyError?: boolean, account?: string, nameError?: boolean) {
    setDialog(undefined)
    setWriteError([keyError && t('credentialFailure'), nameError && t('nameFailed')].filter(Boolean).join(' '))
    if (panel === 'media') {
      void reload()
      return
    }
    if (id) {
      setQuery('')
      choose(brand(id, id).id, id, account ?? id)
      if (!keyError && !nameError && id !== planId && !account) setSaved(t('serviceSaved'))
    } else {
      setQuery('')
      choose(active?.id ?? '')
    }
    void reload()
  }
  const web = view?.namespaces.find(n => n.ns === 'web')
  const batchFor = (field: 'models' | 'selectorServices'): Batch => ({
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
  const testEntry = useMemo(() => {
    if (!detect || browsing || preview || !entryId) return
    const brand = allBrands.find(b => b.id === active?.id)
    const service = brand?.services.find(s => s.id === entryId)
    if (!brand || !service) return
    return detectionEntries([{ ...brand, services: [service] }], t('originalAccount'),
      view?.reasoningDefaults, directory?.default)[0]
  }, [detect, browsing, preview, entryId, allBrands, active?.id, t, view, directory])
  const testable = new Set(testEntry?.routes.flatMap(r => r.targets.map(m => m.model)))
  if (detect && testEntry) batch.actions = keys => {
    const ids = accountModels.filter(row => keys.includes(row.key)).map(row => row.id)
    return <button type="button" disabled={!ids.length || ids.some(id => !testable.has(id))}
      onClick={() => test({ entry: testEntry, models: ids })}>{detect('batch')}</button>
  }
  function toggle(row: LibraryRow) {
    return <button type="button" role="switch" className="vk-switch" data-state={row.visible ? 'checked' : 'unchecked'}
      aria-label={row.name} aria-checked={row.visible} title={row.isDefault && row.visible ? t('hideDefault') : t('visibility')}
      disabled={busy || !view?.writable || row.accountEnabled === false}
      onClick={() => void write(() => setModel(remote, view!, row.key, !row.visible))} />
  }
  return <section className="ov-models vk-ms-page" data-panel={panel} aria-busy={busy} data-openvulcan={section}>
    <style>{styles}</style>
    <SettingsTabs label={t('nav')} toolbar={toolbar} actions={!browsing && view &&
      <button type="button" className="ov-refresh-listing" disabled={busy || reading || refreshing} onClick={() => void refreshModels()}>
        {reading || refreshing ? t('loading') : t('discover')}
      </button>}>
      {([['library', 'title'], ['picker', 'picker'], ['media', 'mediaManager'],
        ['auxiliary', 'auxiliary'], ['thresholds', 'thresholds'], ['catalog', 'directory']] as const).map(([id, label]) =>
        (id !== 'auxiliary' || auxiliary) && <button key={id} type="button" className="vk-dir-row"
          aria-current={panel === id ? 'page' : undefined} onClick={() => setPanel(id)}>{t(label)}</button>)}
    </SettingsTabs>
    {detect && testing && <TestDialog {...testing} close={() => test(undefined)} t={detect} />}
    {panel === 'thresholds' && control && <ThresholdSettings t={t} config={control.value as Thresholds}
      disabled={busy || !view?.writable} save={value => void write(() =>
        writeThreshold(remote, control, value ? { op: 'set', path: ['thresholdNodes'], value }
          : { op: 'unset', path: ['thresholdNodes'] }))} />}
    {panel === 'auxiliary' && directory && view && auxiliary && <Auxiliary t={t} remote={remote} directory={directory}
      groups={pickerGroups(directory.groups, view.models, info, view.modelAccounts, view.selectorServices)} inputs={library?.inputs}
      ns={auxiliary} disabled={busy || !view.writable} write={write} />}
    {panel === 'auxiliary' && control && <UtilityModels t={t} disabled={busy || !view?.writable} revision={control.revision}
      selected={choices?.utilityModels} save={(kind, row) => chooseTarget('utilityModels', kind, row)} />}
    {panel === 'picker' && view && <PickerView t={t} batch={batchFor('models')} brands={brandsFor(configured, info, '')} caption={caption}
      choose={(id, route, account) => {
        setQuery('')
        choose(id, route, account)
        setPanel('library')
      }} toggle={toggle} />}
    {pollFailed && <p role="alert">{t('accountFail')} <button type="button"
      onClick={() => failPoll(false)}>{t('retry')}</button></p>}
    {panel === 'media' && view && <MediaManager t={t} media={workspace.media} view={view} busy={busy} reload={reload}
      accounts={choices?.mediaAccountChoices ?? {}} chooseAccount={(key, id) => chooseTarget('mediaAccountChoices', key, id)}
      connect={id => {
        const source = info?.sources.find(s => s.id === id)
        const profile = profiles.get(id)
        if (source && accountFirst(source)) return () => setDialog({ account: source })
        if (profile) return () => setDialog({ initial: profile })
      }}
      web={web && { ns: web, registry: workspace.web, text: webText, select: (field, value) => void write(async () => {
        const base = (web.base as Record<string, string> | undefined)?.[field]
        const result = await remote.settings.mutate(web.ns, [!value || base === value
          ? { op: 'unset', path: [field] } : { op: 'set', path: [field], value }], web.revision)
        if (!result.ok) throw new Error(result.error.message)
      }) }}
      initial={mediaTarget}
      speech={view.namespaces.find(n => n.ns === 'text-to-speech')}
      transcription={view.namespaces.find(n => n.ns === 'speech-to-text')}
      selectSpeaker={(ns, value, previous) => write(async () => {
        if (ns.ns === 'text-to-speech') {
          const result = await fetch(catalogPath, {
            method: 'POST', cache: 'no-store', redirect: 'error', signal: lifetime,
            headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'select-reader', previous, id: value }),
          })
          if (!result.ok) throw new Error(t('requestFailed'))
          workspace.media.invalidateVoice()
          return
        }
        const base = ns.base as { defaultProvider?: string } | undefined
        const result = await remote.settings.mutate(ns.ns, [base?.defaultProvider === value
          ? { op: 'unset', path: ['defaultProvider'] }
          : { op: 'set', path: ['defaultProvider'], value }], ns.revision)
        if (!result.ok) throw new Error(result.error.message)
      })}
      select={(action, key, change) => write(() => selectMedia(remote, view, action, key, change))} />}
    {panel === 'catalog' && <ModelCatalog t={t} />}
    {(error || writeError || (view && !info && !preview)) && <p role="alert">{error || writeError || t('requestFailed')} <button type="button"
      onClick={() => { setWriteError(''); void reload() }}>{t('retry')}</button></p>}
    {directory?.failures.map(failure => <p role="alert" key={failure.id}>{failure.name} · {failure.message}</p>)}
    {!view && !error && (panel === 'media' ? <MediaLoading t={t} step="mediaLoadSettings" />
      : <p role="status">{t('loading')}</p>)}
    {view && !view.writable && !preview && <p>{t('readonly')}</p>}
    {hiddenDefault && <p role="alert">{t('unavailableDefault')}</p>}
    {saved && !error && !hiddenDefault && <p role="status">{saved}</p>}
    {directory?.default.provider === 'openvulcan-mock' && <p role="alert">{t('retired')}</p>}
    {!browsing && view && directory && <div className="ov-library vk-ms-shell">
      <div className="vk-ms-body">
        <ProviderRail t={t} brands={brands} active={active} choose={choose} query={query} reorder={reorder} revision={view.revision}
          resetOrder={customOrder ? () => saveOrder() : undefined}
          disabled={!view.writable || busy} add={() => setDialog({})}
          search={value => { setQuery(value); setSelected('') }} />
        {active && entry && group ? <article className="ov-supplier vk-ms-main" data-service={entry.id}>
          <div className="ov-head vk-ms-head vk-ms-head-title">
            <ProviderIcon id={active.id} name={active.name} size={30} />
            <h2>{active.name}</h2>
            {accountModels.length > 0 && <span className="ov-total">{accountModels.filter(enabled).length} / {accountModels.length} {t('enabled')}</span>}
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
          <div className="ov-service-visibility">
            <label><button type="button" className="vk-switch" role="switch" data-ov-service-switch={entry.id}
              aria-label={t('showService') + ' · ' + caption(entry)} aria-checked={view.selectorServices?.[entryId] !== false}
              data-state={view.selectorServices?.[entryId] === false ? 'unchecked' : 'checked'} disabled={!view.writable || busy}
              onClick={() => void write(() => setModel(remote, view, entryId, view.selectorServices?.[entryId] === false, 'selectorServices'))} />
              {t('showService')}</label>
            <small>{t('serviceVisibilityHint')}</small>
            <button type="button" className="ov-service-edit" aria-expanded={editingService === entryId}
              onClick={() => setEditingService(editingService === entryId ? '' : entryId)}>
              {t('serviceModels')} <Chevron open={editingService === entryId} />
            </button>
          </div>
          {editingService === entryId && <>
            {control && base?.modelApis?.length ? <AdditionalModels key={'add-' + entryId} t={t} apis={base.modelApis}
              known={[...new Set([...serviceRows.map(r => r.id), ...Object.keys(base.modelLimits ?? {})])]} rows={addedModels(control, entryId)} disabled={busy || !view.writable}
              target={id => base.modelLimits?.[id] && serviceTarget(control, entryId + '/' + id, base.modelLimits[id])}
              commit={(target, ops, done) => void write(async () => {
                await commitModel(remote, target, ops)
                done()
              }, t('modelSaved'))}
              save={(rows, done, effort) => void write(async () => {
                await saveAdditions(remote, control, entryId, rows, effort)
                done()
              })} /> : null}
            <div className="ov-service-models">
              <ModelTable t={t} key={entryId} scopeKey={entry.id} models={serviceRows} batch={batchFor('selectorServices')}>
                {(row, check, picked) => <div key={row.key} className="ov-row vk-mcat-catalog-row" data-selected={picked || undefined}>
                  {check}
                  <div className="ov-route"><span><strong>{row.name}</strong><small>{row.id}</small></span></div>
                  <small className="ov-model-state">{t(row.visible ? 'filterActive' : 'hidden')}</small>
                  <button type="button" className="vk-switch" role="switch" aria-label={row.name} aria-checked={row.visible}
                    data-state={row.visible ? 'checked' : 'unchecked'} disabled={busy || !view.writable}
                    onClick={() => void write(() => setModel(remote, view, row.key, !row.visible, 'selectorServices'))} />
                </div>}
              </ModelTable>
            </div>
          </>}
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
            toggle={(id, value) => void write(() => setModels(remote, view,
              accountRouteIds(id, info), value, 'modelAccounts'))}
            choose={id => {
              setFilter(active.id)
              setService(entry.id)
              selectAccount(entry.id, id)
            }} />
          {credits && <p className="ov-design-credits">
            {credits.shared && t('sharedCredits') + ' '}
            {!!credits.baseOnly.length && t('baseOnlyCredits').replace('{plans}', () => credits.baseOnly.join(' / '))
              .replace('{base}', () => credits.base) + ' '}
            {credits.overflow === 'premium' && t('premiumOverflow') + ' '}
            {!!credits.premiumDirect.length && t('premiumDirect').replace('{models}', () => credits.premiumDirect.join(' / ')) + ' '}
            {(entry.id === 'open-design' || entry.id === 'open-design-account') &&
              <a href={designCredits} target="_blank" rel="noreferrer">{t('designOffer')} ↗</a>}
          </p>}
          <EntryMedia key={'media:' + entry.id} id={entry.id} t={t} media={workspace.media} open={action => setPanel('media', action)} />
          {!preview && !isPlan && base?.id !== 'tavily' && !group.models.length && <p className="ov-missing">{t(info?.accounts.find(a => a.id === group.id)?.listingFailed ? 'catalogError' : 'notConfigured')}</p>}
          {entry.routes.some(r => r.group.models.some(m => !m.serviceHidden)) && <ModelTable key={entry.id} t={t} models={accountModels}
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
            const provider = row.routeProvider ?? group.id
            const expanded = row.key === selected && enabled(row)
            const bounds = isPlan ? planModels?.find(model => model.id === row.id)?.window : undefined
            const limits = base?.modelLimits && Object.hasOwn(base.modelLimits, row.id) ? base.modelLimits[row.id] : undefined
            const targetModel = expanded && view.writable && (limits && control && base
              ? serviceTarget(control, base.id + '/' + row.id, limits)
              : profile && nativeTarget(profile, row.id, base?.anthropicModels))
            const stored = view.reasoningDefaults?.[provider + '/' + row.id]
            const effort = savedLevel({ provider, model: row.id }, row.reasoning, view.reasoningDefaults, directory.default)
            return <div key={row.key} className="ov-item">
              <div className="ov-row vk-mcat-catalog-row" data-selected={picked || undefined}>
                {checkbox}
                <div className="ov-fp-route">
                <button type="button" className="ov-route" aria-expanded={expanded}
                  disabled={!enabled(row)} onClick={() => { setSelected(expanded ? '' : row.key); setSaved('') }}>
                  <span><strong>{row.name}</strong>
                    {row.isDefault && <span className="ov-default">{t('defaultLabel')}</span>}
                    {target?.selection.provider === provider && target.selection.model === row.id &&
                      <span className="ov-current">{t('currentModel')}</span>}
                    <small className="vk-mcat-id">{row.id}</small>
                  </span>
                  <Modalities row={row} t={t} />
                  {enabled(row) && <Chevron open={expanded} />}
                </button>
                {detect && testEntry && testable.has(row.id) && <button type="button" className="ov-fp-test"
                  aria-label={detect('test') + ' · ' + row.name}
                  onClick={() => test({ entry: testEntry, models: [row.id] })}>{detect('test')}</button>}
                </div>
                <small className="ov-model-state" data-enabled={enabled(row)}>
                  {t(row.accountEnabled === false ? 'accountOff' : !row.visible ? 'hidden' : row.available ? 'filterActive' : 'inactive')}
                </small>
                {toggle(row)}
              </div>
              {expanded && <Details key={JSON.stringify([row.key, row.isDefault, effort])} t={t}
                catalog={directory} row={row} provider={provider}
                inputs={control ? info?.accounts.find(a => a.id === provider)?.directInputs?.[row.id]?.map(kind => ({
                  kind, enabled: !!choices?.[directSettings[kind]]?.[provider + '/' + row.id], writable: view.writable,
                  change: value => chooseTarget(directSettings[kind], provider + '/' + row.id, value),
                })) : undefined}
                speed={control && (isPlan || entry.id === codexId) ? {
                  preference: choices?.responseSpeeds?.[provider + '/' + row.id], writable: view.writable,
                  change: value => chooseTarget('responseSpeeds', provider + '/' + row.id, value),
                } : undefined}
                options={targetModel ? {
                  target: targetModel,
                  levels: targetModel.limits ? [...serviceLevels] : targetModel.pi && profile
                    ? profileOptions(schema, profile.namespace, [...profile.route.settingsPath]).levels : [],
                  apply: ops => void write(() => commitModel(remote, targetModel, ops), t('modelSaved')),
                } : undefined}
                node={control && {
                  config: control.value as Thresholds, route: entryId + '/' + row.id, disabled: busy || !view.writable,
                  save: value => {
                    const path = ['thresholdDefaults', entryId + '/' + row.id]
                    void write(() => writeThreshold(remote, control, value ? { op: 'set', path, value } : { op: 'unset', path }))
                  },
                }}
                windowSetting={bounds && {
                  bounds, preference: view.windows[row.key], writable: view.writable,
                  change: value => void write(() => setContextWindow(remote, view, row.key, bounds, value), t('windowSaved')),
                }}
                effort={effort} stored={stored} editable={view.writable && !!view.defaults} busy={busy}
                onSave={level => void write(() => setDefault(remote, view, provider, row.id, level), t('saved'))} />}
            </div>
          }}</ModelTable>}
        </article> : query ? <p>{t('noResults')} <button type="button" onClick={reset}>{t('reset')}</button></p>
          : <p>{t('noProviders')}</p>}
      </div>
    </div>}
    {dialog && <Providers t={t} remote={remote} info={info} onLogin={accountSaved}
      retryPoll={pollFailed ? () => failPoll(false) : undefined} initial={dialog.initial} profiles={profiles}
      account={dialog.account} family={dialog.family} available={available} plan={plan} pi={pi} schema={schema}
      taken={new Set([...profiles.keys(), ...groups.map(group => group.id), ...info?.sources.map(s => s.id) ?? []])}
      close={() => setDialog(undefined)} done={finish} caption={(id, name) => caption({ id, name })} />}
  </section>
}
