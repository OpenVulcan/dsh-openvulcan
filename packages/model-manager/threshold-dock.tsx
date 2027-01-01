import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { section } from '../core/catalog.ts'
import { serviceFor, currentThreshold, defaultThreshold, formatNode, quickNodes, million, fits, parseNode, type Thresholds } from '../core/thresholds.ts'
import type { Directory } from '../harness/directory.ts'
import { readSettings } from '../harness/settings.ts'
import type { Props } from './account-picker.tsx'
import { withSwitchLevel } from './levels.ts'
import { fetchDetails } from './details.tsx'
import type { Translate } from './locales.ts'
import { writeThreshold } from './threshold-settings.tsx'

type Selection = Directory['default']
function routeOf(props: Props, model: Selection) {
  return serviceFor(model.provider, props.directory.getSnapshot()) + '/' + model.model
}

async function settings(props: Props) {
  const view = await readSettings(props.workspace.remote)
  const ns = view.namespaces.find(item => item.ns === section)!
  return { ns, config: ns.value as Thresholds, writable: view.writable }
}

async function choose(props: Props, view: Awaited<ReturnType<typeof settings>>, route: string,
  tokens: number, follow: boolean) {
  const path = ['thresholdSessions', props.session]
  if (follow && !view.config.thresholdSessions?.[props.session]) return view.config
  return writeThreshold(props.workspace.remote, view.ns, follow
    ? { op: 'unset', path } : { op: 'set', path, value: { route, tokens } })
}

function confirmSwitch(t: Translate, current: number, target: number, limit: number, signal: AbortSignal) {
  const label = (n: number) => formatNode(n, t('autoAux'))
  return new Promise<number | undefined>(resolve => {
    const dialog = document.createElement('dialog')
    dialog.className = 'ov-threshold-dialog'
    dialog.setAttribute('aria-label', t('thresholds'))
    const title = document.createElement('strong')
    title.textContent = t('switchNode').replace('{value}', label(target))
    const text = document.createElement('p')
    const fits = current <= limit
    text.textContent = fits ? t('switchQuestion') : t('nodeTooHigh').replace('{value}', label(limit))
    const actions = document.createElement('div')
    const finish = (value?: number) => {
      signal.removeEventListener('abort', cancel)
      dialog.remove()
      resolve(value)
    }
    const cancel = () => finish()
    const button = (name: string, value?: number) => {
      const el = document.createElement('button')
      el.type = 'button'
      el.textContent = name
      el.onclick = () => finish(value)
      actions.append(el)
    }
    button(fits ? t('keepNode').replace('{value}', label(current)) : t('cancel'), fits ? current : undefined)
    button(t('useNode').replace('{value}', label(target)), target)
    dialog.append(title, text, actions)
    dialog.oncancel = cancel
    signal.addEventListener('abort', cancel, { once: true })
    document.body.append(dialog)
    dialog.showModal()
  })
}

// The controlled Bot picker has its own writer. Both pickers use the same confirmation
// and commit the threshold only after the model writer accepted the selection.
export async function switchWithThreshold(props: Props, input: Selection, signal: AbortSignal,
  apply: () => Promise<{ ok: boolean }>) {
  const currentModel = () => props.modelDirectory.store.getSnapshot().current
  const previous = currentModel()
  const route = routeOf(props, input)
  const config = props.preferences.getSnapshot().value
  const cancelled = { ok: true, value: undefined }
  if (signal.aborted) return cancelled
  if (!previous || routeOf(props, previous) === route || (config &&
    !config.thresholdSessions?.[props.session] && !config.thresholdDefaults?.[route] &&
    !config.thresholdDefaults?.[routeOf(props, previous)])) return apply()
  const stale = () => {
    const active = currentModel()
    return signal.aborted || active?.provider !== previous.provider || active.model !== previous.model
  }
  try {
    const view = await settings(props)
    if (stale()) return cancelled
    const [from, to] = await Promise.all([previous, input].map(row =>
      fetchDetails(row.provider, row.model, signal).catch(() => undefined)))
    if (stale()) return cancelled
    if (!to?.contextWindow || !view.writable) return apply()
    const current = currentThreshold(view.config, props.session, routeOf(props, previous), from?.contextWindow)
    const target = defaultThreshold(view.config, route, to.contextWindow)
    const selected = current === target ? target
      : await confirmSwitch(props.translate, current, target, to.contextWindow, signal)
    if (stale() || selected === undefined) return cancelled
    const result = await apply()
    if (result.ok) await choose(props, view, route, selected, selected === target)
    return result
  } catch {
    return { ok: false, error: { code: 'CONTEXT_THRESHOLD', message: props.translate('nodeFailed') } }
  }
}

// RC.1 uses the same directory for the composer, account submenu and /model.
// RC.1 的输入框、账号子菜单和 /model 都通过同一个目录切换模型。
const guards = new WeakMap<Props['modelDirectory'], { count: number; ready(): Promise<void>; stop(): void }>()
function guard(props: Props) {
  const directory = props.modelDirectory
  const existing = guards.get(directory)
  if (existing) {
    existing.count++
    return () => { if (!--existing.count) existing.stop() }
  }
  const abort = new AbortController()
  const original = directory.select
  let pending = Promise.resolve()
  const change = async (requested: Selection) => {
    const { current: previous, groups } = directory.store.getSnapshot()
    const config = props.preferences.getSnapshot().value
    const input = withSwitchLevel(requested, previous, groups, config?.reasoningDefaults, props.catalog.getSnapshot().value?.default)
    return switchWithThreshold(props, input, abort.signal, () => original.call(directory, input))
  }
  const select = (input: Selection) => {
    const task = pending.then(() => abort.signal.aborted ? { ok: true } : change(input))
    pending = task.then(() => {}, () => {})
    return task
  }
  directory.select = select
  const entry = { count: 1, ready: () => pending, stop() {
    abort.abort()
    if (directory.select === select) directory.select = original
    guards.delete(directory)
  } }
  guards.set(directory, entry)
  return () => { if (!--entry.count) entry.stop() }
}

export function QuickNodes({ props, model, windowSize, onSaved }: { props: Props; model: Selection
  windowSize?: number; onSaved?: (config: Thresholds) => void }) {
  const t = props.translate
  const [data, setData] = useState<{ config: Thresholds; limit: number; writable: boolean }>()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const route = routeOf(props, model)
  useEffect(() => {
    const abort = new AbortController()
    let generation = 0
    const refresh = async () => {
      const id = ++generation
      try {
        // Model selection is published before the associated session setting is committed.
        // 宿主会先发布换模事件，再完成会话阈值保存，浮卡要等待两者都生效。
        await guards.get(props.modelDirectory)?.ready()
        if (abort.signal.aborted || id !== generation) return
        const [view, info] = await Promise.all([settings(props), windowSize ? { contextWindow: windowSize }
          : fetchDetails(model.provider, model.model, abort.signal)])
        if (abort.signal.aborted || id !== generation) return
        if (!info.contextWindow) throw new Error('No context window.')
        setData({ config: view.config, limit: info.contextWindow, writable: view.writable })
        setFailed(false)
      } catch { if (!abort.signal.aborted && id === generation) setFailed(true) }
    }
    const off = props.workspace.remote.$on('settings/document-updated', () => void refresh())
    void refresh()
    return () => { abort.abort(); off() }
  }, [model.provider, model.model, props.session, windowSize])
  if (!data) return <small>{t(failed ? 'detailsFailed' : 'loading')}</small>
  const base = defaultThreshold(data.config, route, data.limit)
  const active = currentThreshold(data.config, props.session, route, data.limit)
  async function save(n: number, follow = false) {
    if (!data || busy || !data.writable) return
    setBusy(true)
    setFailed(false)
    try {
      const view = await settings(props)
      const current = props.modelDirectory.store.getSnapshot().current
      if (current?.provider !== model.provider || current.model !== model.model) return
      const config = await choose(props, view, route, n, follow)
      onSaved?.(config)
      setEditing(false)
      setData({ ...data, config })
    } catch { setFailed(true) } finally { setBusy(false) }
  }
  const saved = data.config.thresholdSessions?.[props.session]
  const locked = saved?.route === route && saved.tokens === active
  const nodes = quickNodes(data.config, data.limit, base)
  const custom = active > 0 && !nodes.includes(active)
  const input = parseNode(text)
  const valid = fits(input ?? 0, data.limit)
  const blocked = busy || !data.writable
  const item = (n: number) => <button key={n} type="button" data-node={n} className="vk-seg-item"
    aria-pressed={!editing && n === active} disabled={blocked}
    onClick={() => void save(n)}>{formatNode(n, '')}</button>
  return <div className="ov-quick-nodes vk-ctx-window">
    <div className="vk-sum-title">
      <strong>{t('nodeWindow')}</strong>
      <button type="button" title={t('followModel') + ' · ' + formatNode(base, t('autoAux'))}
        disabled={blocked || !locked} onClick={() => void save(base, true)}>
        {locked ? t('lockedNode') + ' ↺' : t('followModel') + ' · ' + formatNode(base, t('autoAux'))}
      </button>
    </div>
    <div className="vk-seg" role="group" aria-label={t('nodeWindow')}>
      {nodes.filter(n => n < million).map(item)}
      <button type="button" className="vk-seg-item" data-ov-custom="" aria-pressed={editing || custom}
        aria-label={t('customNode')} disabled={blocked}
        onClick={() => { setText(active ? String(active) : ''); setEditing(!editing) }}>
        {custom ? formatNode(active, '') : t('customNode')}
      </button>
      {nodes.filter(n => n >= million).map(item)}
    </div>
    {editing && <form onSubmit={event => {
      event.preventDefault()
      event.stopPropagation()
      if (valid && input && !blocked) void save(input)
    }}>
      <input autoFocus value={text} onChange={e => setText(e.target.value)} aria-label={t('customNode')}
        placeholder="200K / 200000" aria-invalid={!!text && !valid} disabled={blocked} />
      <button type="submit" disabled={blocked || !valid}>{t('applyNode')}</button>
      <button type="button" onClick={() => setEditing(false)}>{t('cancel')}</button>
      <small>{t('nodeLimit').replace('{value}', data.limit.toLocaleString())}</small>
      {!!base && <button type="button" onClick={() => void save(0)} disabled={blocked}>{t('autoAux')}</button>}
    </form>}
    {failed && <small role="alert">{t('nodeFailed')}</small>}
  </div>
}

function LockedNode({ props, model }: { props: Props; model: Selection }) {
  const config = useSyncExternalStore(useCallback(fn => props.preferences.subscribe(fn), [props.preferences]),
    () => props.preferences.getSnapshot()).value
  const saved = config?.thresholdSessions?.[props.session]
  const [limit, setLimit] = useState<number>()
  const route = routeOf(props, model)
  const tokens = saved?.route === route ? saved.tokens : undefined
  useEffect(() => {
    if (!tokens) return
    const abort = new AbortController()
    void fetchDetails(model.provider, model.model, abort.signal)
      .then(info => { if (!abort.signal.aborted) setLimit(info.contextWindow) })
      .catch(() => { if (!abort.signal.aborted) setLimit(undefined) })
    return () => abort.abort()
  }, [tokens, model.provider, model.model, config?.thresholdDefaults])
  if (!tokens || !fits(tokens, limit)) return null
  return <span aria-hidden="true" className="ov-locked-node">
    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="3" y="7" width="10" height="7" rx="1" /><path d="M5 7V5a3 3 0 0 1 6 0v2M8 10v2" />
    </svg>
    {formatNode(tokens, '')}
  </span>
}

export function ThresholdDock(props: Props) {
  const { store } = props.modelDirectory
  const model = useSyncExternalStore(store.subscribe, store.getSnapshot).current
  const marker = useRef<HTMLSpanElement>(null)
  const [trigger, setTrigger] = useState<HTMLElement>()
  const [panel, setPanel] = useState<HTMLElement>()
  useLayoutEffect(() => guard(props), [props.modelDirectory, props.session])
  useLayoutEffect(() => {
    const dock = marker.current?.closest('[data-composer-dock]')
    if (!dock) return
    // Reuse the live context popover and its anchor, focus handling and dismissal.
    // 复用当前上下文浮卡及其锚点、焦点和关闭行为。
    const sync = () => {
      const anchor = dock.querySelector<HTMLElement>('[style*="--dsh-context-"]')
      const button = anchor?.querySelector<HTMLElement>('button[aria-haspopup=dialog]')
      setTrigger(button ?? undefined)
      const target = button?.getAttribute('aria-expanded') === 'true' && anchor ? Array.from(document.querySelectorAll<HTMLElement>('[role=dialog][style*="--dsh-context-"]'))
        .find(el => el.style.getPropertyValue('position-anchor') === anchor.style.getPropertyValue('anchor-name')) : undefined
      setPanel(target ?? undefined)
    }
    const observer = new MutationObserver(sync)
    observer.observe(dock, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-expanded'] })
    sync()
    return () => observer.disconnect()
  }, [props.session])
  return <><span ref={marker} hidden />
    {trigger && model && createPortal(<LockedNode key={JSON.stringify([props.session, model.provider, model.model])}
      props={props} model={model} />, trigger)}
    {panel && model && createPortal(<QuickNodes key={JSON.stringify([props.session, model.provider, model.model])}
      props={props} model={model} />, panel)}
  </>
}
