import { useCallback, useEffect, useRef, useState } from 'react'
import { section, type Provider } from '../core/catalog.ts'
import { filterGroups, groupsFor, type Directory } from '../harness/directory.ts'
import { MediaManager } from './media.tsx'
import { readSettings, setContextWindow, setDefault, setMediaModel, setModel, type Snapshot } from '../harness/settings.ts'
import { modelDescriptions, type Translate } from './locales.ts'
import { AccountControls, planProvider, usePlan } from './plan.tsx'
import { planId } from '../provider-chatgpt/contracts.ts'
import type { NativeRemote } from '../harness/native.ts'
import { ModelCatalog } from './catalog.tsx'
import { Details } from './details.tsx'
import { Accounts } from './accounts.tsx'
import styles from './styles.css'

type Panel = 'library' | 'catalog' | 'media' | 'accounts'
interface Props {
  t: Translate
  remote: NativeRemote
  providers: readonly Provider[]
  lifetime: AbortSignal
}

const accountPage = section + '/accounts'
function initialPanel(): Panel {
  try { return sessionStorage.getItem(accountPage) === '1' ? 'accounts' : 'library' }
  catch { return 'library' }
}

function Chevron({ open }: { open: boolean }) {
  return <svg className="ov-chevron" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
    <path d={open ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5'} fill="none" stroke="currentColor" strokeWidth="1.5" />
  </svg>
}

export function ModelPage({ remote, providers, t, lifetime }: Props) {
  const plan = usePlan()
  // A host provider refresh can remount this slot during browser authorization.
  // 宿主刷新供应商时可能重挂设置页。只保留账号页导航，不在组件外保存密钥或表单。
  const [panel, show] = useState<Panel>(initialPanel)
  function setPanel(next: Panel) {
    try {
      if (next === 'accounts') sessionStorage.setItem(accountPage, '1')
      else sessionStorage.removeItem(accountPage)
    } catch { /* The panel also works with browser storage disabled. */ }
    show(next)
    setSaved('')
  }
  const browsing = panel !== 'library'
  const [view, setView] = useState<Snapshot>()
  const [directory, setDirectory] = useState<Directory>()
  const [error, setError] = useState('')
  const [writeError, setWriteError] = useState('')
  const [busy, setBusy] = useState(false)
  const [saved, setSaved] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const [folded, setFolded] = useState<Record<string, boolean>>({})
  const [selected, setSelected] = useState('')
  const mounted = useRef(false)
  const generation = useRef(0)
  const end = useRef<HTMLDivElement>(null)
  const reload = useCallback(async () => {
    if (lifetime.aborted || !mounted.current) return
    const request = ++generation.current
    try {
      // Remote service lookup can throw synchronously when Harness replaces the settings context.
      // 宿主重建设置时，访问失效的服务会同步抛错。两个操作都转成受 Promise.all 监管的任务。
      const [next, catalog] = await Promise.all([readSettings(remote), (async () => remote.models.catalog())()])
      if (lifetime.aborted || request !== generation.current) return
      setView(next)
      setDirectory(catalog.ok ? catalog.value : undefined)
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

  const groups = directory && view ? groupsFor(directory, [planProvider(plan.status), ...providers], view) : []
  const shown = filterGroups(groups, query, filter)
  const hiddenDefault = groups.some(group => group.models.some(row => row.isDefault && !row.visible))
  const reset = () => { setFilter(''); setQuery(''); setSelected('') }
  const searching = !!query.trim() || !!filter
  return <section className="ov-models" aria-busy={busy} data-openvulcan={section}>
    <style>{styles}</style>
    <header className="ov-heading">
      <h2>{t(panel === 'accounts' ? 'accounts' : panel === 'media' ? 'mediaManager' : panel === 'catalog' ? 'directory' : 'title')}</h2>
      {browsing ? <button type="button" className="ov-browse" onClick={() => setPanel('library')}>{t('backToModels')}</button>
        : <>
          <button type="button" onClick={() => setPanel('accounts')}>{t('accounts')}</button>
          <button type="button" onClick={() => setPanel('catalog')}>{t('directory')}</button>
          <button type="button" className="ov-browse" onClick={() => setPanel('media')}>{t('mediaManager')}</button>
        </>}
      <button type="button" onClick={() => end.current?.scrollIntoView({ block: 'start' })}>{t('providers')} ↓</button>
    </header>
    {panel === 'accounts' && view && <Accounts t={t} writable={view.writable} />}
    {panel === 'media' && view && <MediaManager t={t} view={view} busy={busy}
      toggle={(key, value) => write(() => setMediaModel(remote, view, key, value))} />}
    {panel === 'catalog' && <ModelCatalog remote={remote} t={t} groups={groups} reload={reload}
      writable={!!view?.writable && !busy}
      enable={key => write(() => setModel(remote, view!, key, true))} />}
    {!browsing && <div className="ov-search">
      <label>
        <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <circle cx="8.5" cy="8.5" r="5.8" /><path d="m13 13 4.5 4.5" />
        </svg>
        <input type="search" value={query} placeholder={t('search')} aria-label={t('search')}
          onChange={event => { setQuery(event.target.value); setSelected('') }} />
      </label>
      <select aria-label={t('filter')} value={filter}
        onChange={event => { setFilter(event.target.value); setSelected('') }}>
        <option value="">{t('all')}</option>
        {groups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
      </select>
    </div>}
    {(error || writeError) && <p role="alert">{error || writeError} <button type="button"
      onClick={() => { setWriteError(''); void reload() }}>{t('retry')}</button></p>}
    {directory?.failures.map(failure => <p role="alert" key={failure.id}>{failure.name} · {failure.message}</p>)}
    {!view && !error && <p>{t('loading')}</p>}
    {view && !view.writable && <p>{t('readonly')}</p>}
    {hiddenDefault && <p role="alert">{t('unavailableDefault')}</p>}
    {saved && !error && !hiddenDefault && <p role="status">{saved}</p>}
    {!browsing && view && directory && !shown.length && <p>{t('noResults')} <button type="button" onClick={reset}>{t('reset')}</button></p>}
    {!browsing && view && directory && shown.map(group => {
      const isPlan = group.id === planId
      const managed = isPlan || providers.some(p => p.id === group.id)
      const active = group.models.filter(model => model.visible && model.available).length
      const open = searching || (Object.hasOwn(folded, group.id) ? !folded[group.id] : managed)
      return <article key={group.id}>
        <button type="button" className="ov-head" aria-expanded={open} disabled={searching}
          onClick={() => setFolded(old => ({ ...old, [group.id]: open }))}>
          <Chevron open={open} />
          <strong>{group.name}</strong>
          {!open && group.models.some(row => row.isDefault) && <span className="ov-default">{t('defaultLabel')}</span>}
          <span className="ov-badge">{t(isPlan ? 'plan' : managed ? 'local' : 'native')}</span>
          {!!group.models.length && <span className="ov-total">{active} / {group.models.length} {t('enabled')}</span>}
        </button>
        {open && isPlan && <AccountControls t={t} plan={plan} />}
        {open && group.models.map(row => {
          const description = modelDescriptions[row.key]
          const expanded = row.key === selected && row.available && row.visible
          const bounds = isPlan ? plan.status?.models.find(model => model.id === row.id)?.window : undefined
          const effort = row.isDefault ? directory.default.reasoningEffort : undefined
          return <div key={row.key} className="ov-item">
            <div className="ov-row">
              <button type="button" className="ov-route" aria-expanded={expanded}
                disabled={!row.visible || !row.available} onClick={() => { setSelected(expanded ? '' : row.key); setSaved('') }}>
                <span><strong>{row.name}</strong>
                  {row.isDefault && <span className="ov-default">{t('defaultLabel')}</span>}
                  <small>{description ? t(description) : row.id}</small>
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
      </article>
    })}
    <div ref={end} className="ov-end" />
  </section>
}
