import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { SettingsTabs } from '../settings/tabs.tsx'
import { preferences, preferenceKey, referenceBytes, routesFor, testModel, type Entry, type Route } from './client.ts'
import { directoryTasks, type DetectionDirectory, type DirectoryState } from './directory.ts'
import { sources, timeouts, type Preferences, type Progress } from './contracts.ts'
import type { DetectionText } from './locales.ts'
import { Results, type Item } from './results.tsx'
import styles from './page.css'

type Text = { t: DetectionText }
export interface Selection { entry: Entry; models: string[]; account?: string }
interface TestProps extends Text, Selection { initial?: Preferences; close(): void }
const mode = (count: number) => count === 1 ? 'quick' : 'standard'
function label(r: Route, routes: Route[], t: DetectionText) {
  const name = r.label || t('original')
  return routes.some(x => r !== x && (x.label || t('original')) === name) ? name + ' · ' + r.account : name
}

function About({ t }: Text) {
  return <div className="ov-fp-about">
    <span>{t('about')}</span>
    <a href="https://github.com/Ikaleio/dubias" target="_blank" rel="noreferrer">Dubias ↗</a>
    <a href="https://github.com/Ikaleio/dubias/blob/main/LICENSE" target="_blank" rel="noreferrer">MIT ↗</a>
  </div>
}

function Options({ t, value, change }: Text & { value: Preferences; change(v: Preferences): void }) {
  return <div className="ov-fp-fields">
    <label>{t('mode')}<select value={value.count} onChange={e => change({ ...value, count: e.target.value === '1' ? 1 : 3 })}>
      {[1, 3].map(n => <option key={n} value={n}>{t(mode(n))}</option>)}
    </select></label>
    {value.count > 1 && <label>{t('scheduling')}<select value={value.parallel === false ? 'serial' : 'parallel'}
      onChange={e => change({ ...value, parallel: e.target.value === 'parallel' })}>
      <option value="parallel">{t('parallel')}</option><option value="serial">{t('serial')}</option>
    </select></label>}
    <label>{t('source')}<select value={value.source} onChange={e => change({ ...value, source: e.target.value as Preferences['source'] })}>
      {sources.map(id => <option key={id} value={id}>{t(id)}</option>)}
    </select></label>
    <label>{t('timeout')}<select value={value.timeout} onChange={e => change({ ...value, timeout: Number(e.target.value) as Preferences['timeout'] })}>
      {timeouts.map(n => <option key={n}>{n}</option>)}
    </select></label>
  </div>
}

export function TestDialog({ entry, models, account, initial, close, t }: TestProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const active = useRef<AbortController | null>(null)
  const routes = routesFor(entry, models)
  const [selected, select] = useState(account ?? (entry.routes.length === 1 ? routes[0]?.account : '') ?? '')
  const route = routes.find(r => r.account === selected)
  const targets = route?.targets.filter(m => models.includes(m.model)) ?? []
  const [prefs, setPrefs] = useState(() => initial ?? preferences())
  const [items, setItems] = useState<Item[]>([])
  const [running, setRunning] = useState(false)
  const [duration, setDuration] = useState(0)
  const [cancelled, setCancelled] = useState(false)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => { active.current?.abort(); node.close() }
  }, [])
  const cancel = () => { active.current?.abort(); setCancelled(true) }
  async function run() {
    if (!route || active.current || !targets.length) return
    const controller = active.current = new AbortController()
    const { signal } = controller
    const started = performance.now()
    setDuration(0)
    const timer = setInterval(() => setDuration(performance.now() - started), 250)
    signal.addEventListener('abort', () => clearInterval(timer), { once: true })
    setRunning(true)
    setCancelled(false)
    setItems([])
    try {
      for (const target of targets) {
        if (signal.aborted) break
        let latest: Progress = { completed: 0, phase: 'loading', preparing: 'verifyModel' }
        const update = (progress: Progress) => {
          latest = progress
          setItems(old => [...old.filter(item => item.name !== target.model), { name: target.model, progress }])
        }
        update(latest)
        try {
          const result = await testModel(target, prefs, signal, update)
          update(result)
          if (result.error === 'busy' || result.error === 'dataFailed') break
        } catch {
          update({ ...latest, phase: 'done', error: signal.aborted ? 'cancelled' : 'unavailable' })
          break
        }
      }
    } finally {
      clearInterval(timer)
      setDuration(performance.now() - started)
      active.current = null
      setRunning(false)
    }
  }
  return <dialog ref={dialog} className="ov-fp ov-fp-dialog" data-results={items.length > 0 || undefined} aria-label={t('title')}
    onCancel={event => { event.preventDefault(); if (running) cancel(); else close() }}>
    <style>{styles}</style>
    <header><strong>{items.length ? t('results') : t('confirm')}</strong>
      <button type="button" aria-label={t('close')} onClick={close}>×</button></header>
    <div className="ov-fp-content">
      {items.length > 0 ? <>
        <div className="ov-fp-context"><strong>{entry.name}</strong> · {route && label(route, entry.routes, t)} · {t(mode(prefs.count))}
          {prefs.count === 3 && <> · {t(prefs.parallel === false ? 'serial' : 'parallel')}</>}</div>
        <Results t={t} items={items} total={models.length} count={prefs.count}
          running={running} cancelled={cancelled} duration={duration} />
      </> : <>
        <strong>{entry.name}</strong>
        {entry.routes.length > 1 && !account ? <label>{t('account')}
          <select value={selected} onChange={e => select(e.target.value)}>
            <option value="">{t('choose')}</option>
            {entry.routes.map(r => <option key={r.account} value={r.account} disabled={!routes.includes(r)}>{label(r, entry.routes, t)}</option>)}
          </select>
        </label> : <div>{t('account')} · {route && label(route, entry.routes, t)}</div>}
        {!routes.length && <p role="alert">{t('missing')}</p>}
        <div className="ov-fp-tags">{models.map(id => <span key={id}>{id} {targets.find(m => m.model === id)?.effort}</span>)}</div>
        <Options t={t} value={prefs} change={setPrefs} />
        <strong>{t('requests')} · {models.length} × {prefs.count} = {models.length * prefs.count}</strong>
        <p className="ov-fp-warning">{t('notice')}</p>
        <About t={t} />
      </>}
    </div>
    <footer>
      <button type="button" onClick={running ? cancel : close}>{t(running ? 'stop' : !items.length ? 'cancel' : 'close')}</button>
      {!running && (items.length ? <button type="button" onClick={() => setItems([])}>{t('again')}</button> :
        <button type="button" className="ov-fp-primary" disabled={!route || !targets.length} onClick={() => void run()}>{t('start')}</button>)}
    </footer>
  </dialog>
}

function DirectoryStatus({ t, state }: Text & { state: DirectoryState }) {
  const [now, tick] = useState(performance.now())
  const { started, waiting, error } = state
  useEffect(() => {
    if (started === undefined) return
    const timer = setInterval(() => tick(performance.now()), 250)
    return () => clearInterval(timer)
  }, [started])
  const total = directoryTasks.length
  return <div className="ov-fp-directory" role={error ? 'alert' : 'status'}>
    <header>
      <strong className={error ? undefined : 'ov-fp-working'}>{t(error ?? 'prepareDirectory')}</strong>
      {started !== undefined && <small>{total - waiting.length}/{total} · {t('elapsed')} {Math.max(0, (now - started) / 1000).toFixed(1)}s</small>}
    </header>
    {!error && <progress aria-label={t('prepareDirectory')} max={total} value={total - waiting.length} />}
    <div>{directoryTasks.map(task => <span key={task} data-waiting={waiting.includes(task)}>
      {waiting.includes(task) ? error ? '×' : '…' : '✓'} {t(task)}
    </span>)}</div>
  </div>
}

function DetectionPanel({ t, state }: Text & { state: DirectoryState }) {
  const entries = state.entries ?? []
  const [service, setService] = useState('')
  const [account, setAccount] = useState('')
  const [picked, setPicked] = useState<string[]>([])
  const [prefs, setPrefs] = useState(preferences)
  const [temporary, setTemporary] = useState(false)
  const [test, setTest] = useState<Selection>()
  const [bytes, setBytes] = useState<number>()
  const waiting = state.started !== undefined || state.error || !state.entries
  useEffect(() => {
    if (test) return
    let live = true
    void referenceBytes().then(value => { if (live) setBytes(value) }).catch(() => {})
    return () => { live = false }
  }, [test])
  const entry = entries.find(e => e.id === service) ?? (!service ? entries[0] : undefined)
  const route = entry?.routes.find(r => r.account === account) ?? (!account && entry?.routes.length === 1 ? entry.routes[0] : undefined)
  useEffect(() => setPicked([]), [entry?.id, route?.account])
  const ids = route?.targets.map(m => m.model) ?? []
  const chosen = ids.filter(id => picked.includes(id))
  return <div className="ov-fp ov-fp-panel">
    <style>{styles}</style>
    <About t={t} />
    <section>
      <h3>{t('config')} <small>{t('custom')}</small></h3>
      <Options t={t} value={prefs} change={value => {
        setPrefs(value)
        try { localStorage.setItem(preferenceKey, JSON.stringify(value)); setTemporary(false) } catch { setTemporary(true) }
      }} />
      <div className="ov-fp-cache">
        {bytes != null && <span data-present={bytes > 0}>{bytes ? t('cached') + ' · ' + (bytes / 1048576).toFixed(1) + ' MiB' : t('notCached')}</span>}
        <small>{t('cache')}</small>
      </div>
      {temporary && <small role="alert">{t('unsaved')}</small>}
    </section>
    <section>
      <h3>{t('select')}</h3>
      {waiting && <DirectoryStatus t={t} state={state} />}
      {(!waiting || entries.length > 0) && <>
        <div className="ov-fp-fields">
          <label>{t('service')}<select value={entry?.id ?? ''} onChange={e => {
            setService(e.target.value); setAccount(''); setPicked([])
          }}>
            {!entry && <option value="">—</option>}
            {entries.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select></label>
          <label>{t('account')}<select value={route?.account ?? ''} onChange={e => { setAccount(e.target.value); setPicked([]) }}>
            {!route && <option value="">{t('choose')}</option>}
            {entry?.routes.map(r => <option key={r.account} value={r.account}>{label(r, entry.routes, t)}</option>)}
          </select></label>
        </div>
        {!entry ? <p>{t('empty')}</p> : !route ? <p>{t('choose')}</p> : <>
          <header><strong>{t('models')} · {chosen.length}/{ids.length}</strong>
            <button type="button" onClick={() => setPicked(chosen.length === ids.length ? [] : ids)}>{t(chosen.length === ids.length ? 'clear' : 'all')}</button></header>
          <div className="ov-fp-models">
            {route.targets.map(m => <label key={m.model} title={m.model}>
              <input type="checkbox" checked={chosen.includes(m.model)} onChange={e => setPicked(e.target.checked ?
                [...chosen, m.model] : chosen.filter(id => id !== m.model))} />
              <span>{m.name}<small>{m.model}</small></span>
            </label>)}
          </div>
          <footer><small>{t('requests')} · {chosen.length} × {prefs.count} = {chosen.length * prefs.count}</small>
            <button type="button" className="ov-fp-primary" disabled={!chosen.length || !!waiting}
            onClick={() => setTest({ entry, account: route.account, models: chosen })}>{t(chosen.length > 1 ? 'batch' : 'test')}</button></footer>
        </>}
      </>}
    </section>
    {test && <TestDialog {...test} initial={prefs} close={() => setTest(undefined)} t={t} />}
  </div>
}

export function DetectionPage({ t, directory }: Text & { directory: DetectionDirectory }) {
  const state = useSyncExternalStore(directory.subscribe, directory.snapshot)
  return <div data-ov-detection-page="">
    <SettingsTabs label={t('title')} actions={<button type="button" disabled={state.started !== undefined}
      onClick={directory.refresh}>{t('refresh')}</button>}>
      <button className="vk-dir-row" type="button" aria-current="page">{t('title')}</button>
    </SettingsTabs>
    <DetectionPanel t={t} state={state} />
  </div>
}
