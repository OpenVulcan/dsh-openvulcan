import { outcomePath, sessionLimit, type Outcome } from './outcomes.ts'
import type { NoticeText } from './locales.ts'

const storageKey = 'openvulcan.notifications.v1'
export const defaults = { enabled: false, completed: true, error: true, showTitle: false }
type Preferences = typeof defaults
type Permission = NotificationPermission | 'unsupported'
type Feedback = 'sent' | 'failed' | 'unsaved'
interface State { settings: Preferences; permission: Permission; busy: boolean; feedback?: Feedback }
interface Row {
  title?: string
  origin?: string
  retainedBy: { mainView?: number }
}

export interface NoticeHost {
  remote: { $on(event: 'api-session/status', fn: (id: string, running: boolean) => void): () => void }
  sessions: { list: { getSnapshot(): { byId: Record<string, Row> } } }
  uiWorkspace: { openSession(id: string): void }
  layout: { panelInfo: { getSnapshot(): { activePanelId: string | null } } }
}

export function loadSettings(raw: string | null): Preferences {
  if (!raw) return defaults
  try {
    const value = JSON.parse(raw)
    if (Object.keys(defaults).every(k => typeof value?.[k] === 'boolean')) {
      const { enabled, completed, error, showTitle } = value
      return { enabled, completed, error, showTitle }
    }
  } catch { /* A damaged setting must never grant delivery. 损坏的设置不得开启通知。 */ }
  return defaults
}

function read() {
  try { return loadSettings(localStorage.getItem(storageKey)) }
  catch { return defaults }
}

function permission(): Permission {
  try { if (typeof Notification === 'function') return Notification.permission }
  catch { /* The browser can block access to the API. 浏览器可能限制访问。 */ }
  return 'unsupported'
}

export function message(t: NoticeText, kind: Outcome['kind'], title?: string) {
  const name = title?.replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim()
  return { title: 'DeepSeek Harness', body: t(kind) + (name ? ' · ' + Array.from(name).slice(0, 80).join('') : '') }
}

async function lookup(id: string, signal: AbortSignal): Promise<Outcome | null> {
  const response = await fetch(outcomePath, { method: 'POST', headers: { 'X-OpenVulcan': '1' }, body: id, signal })
  if (!response.ok) throw new Error('Notification status unavailable')
  const result = await response.json()
  if (result === null) return null
  if (!Number.isSafeInteger(result?.seq) || !['completed', 'error'].includes(result.kind)) {
    throw new Error('Invalid notification status')
  }
  return result
}

export function notifications(host: NoticeHost, t: NoticeText) {
  let state: State = { settings: read(), permission: permission(), busy: false }
  const listeners = new Set<() => void>()
  const pending = new Map<string, AbortController>()
  const shown = new Map<string, Notification>()
  const seen = new Map<string, number>()
  let disposed = false
  const row = (id: string) => host.sessions.list.getSnapshot().byId[id]
  const watching = (session: Row) => (session.retainedBy.mainView ?? 0) > 0 &&
    host.layout.panelInfo.getSnapshot().activePanelId === null &&
    document.visibilityState === 'visible' && document.hasFocus()
  const cancel = (id: string) => {
    pending.get(id)?.abort()
    pending.delete(id)
  }
  const close = (id: string) => {
    const n = shown.get(id)
    if (!n) return
    shown.delete(id)
    n.onclick = n.onerror = n.onclose = n.onshow = null
    try { n.close() } catch { /* The operating system may already have removed it. 系统可能已移除该通知。 */ }
  }
  const clear = () => {
    for (const id of pending.keys()) cancel(id)
    for (const id of shown.keys()) close(id)
  }
  const update = (patch: Partial<State>) => {
    if (disposed) return
    state = { ...state, ...patch }
    if (!state.settings.enabled || state.permission !== 'granted') clear()
    else if (patch.settings) {
      for (const id of shown.keys()) close(id)
    }
    listeners.forEach(fn => fn())
  }
  const refresh = () => update({ permission: permission(), feedback: undefined })
  function send(id: string, content: ReturnType<typeof message>, open?: () => void) {
    close(id)
    const n = new Notification(content.title, { body: content.body, tag: 'openvulcan:' + id })
    if (shown.size >= sessionLimit) close(shown.keys().next().value!)
    shown.set(id, n)
    n.onclose = () => { if (shown.get(id) === n) shown.delete(id) }
    n.onerror = () => { close(id); update({ permission: permission(), feedback: 'failed' }) }
    n.onclick = () => {
      close(id)
      window.focus()
      if (open) open()
      else if (id && row(id)) host.uiWorkspace.openSession(id)
    }
    if (!id) n.onshow = () => update({ feedback: 'sent' })
  }
  // No history scan or background timer. Resolve the reason only on a live idle event.
  // 只在实时空闲事件到达时读取结束原因，不扫描历史或定时轮询。
  async function idle(id: string) {
    const { enabled, completed, error } = state.settings
    const before = row(id)
    if (!enabled || (!completed && !error) || permission() !== 'granted' || !before ||
      before.origin === 'subagent' || before.origin === 'side' || watching(before) || pending.has(id)) return
    const abort = new AbortController()
    pending.set(id, abort)
    try {
      const result = await lookup(id, AbortSignal.any([abort.signal, AbortSignal.timeout(5000)]))
      if (!result || abort.signal.aborted || seen.get(id) === result.seq) return
      seen.delete(id)
      seen.set(id, result.seq)
      if (seen.size > sessionLimit) seen.delete(seen.keys().next().value!)
      const session = row(id)
      const prefs = state.settings
      if (session && prefs.enabled && prefs[result.kind] && !watching(session) && permission() === 'granted') {
        send(id, message(t, result.kind, prefs.showTitle ? session.title : undefined))
      }
    } catch {
      if (!abort.signal.aborted) update({ feedback: 'failed' })
    } finally {
      if (pending.get(id) === abort) pending.delete(id)
    }
  }
  const off = host.remote.$on('api-session/status', (id, running) => {
    if (running) { cancel(id); close(id) }
    else void idle(id)
  })
  const sync = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) update({ settings: read(), feedback: undefined })
  }
  window.addEventListener('storage', sync)
  window.addEventListener('focus', refresh)

  async function request() {
    if (state.busy) return
    update({ busy: true, feedback: undefined })
    try { await Notification.requestPermission(); refresh() }
    catch { update({ feedback: 'failed' }) }
    finally { update({ busy: false }) }
  }
  return {
    assistant(kind: string, body: string, open: () => void) {
      const prefs = state.settings
      if (disposed || !prefs.enabled || !prefs[kind === 'failed' || kind === 'replyFailed' || kind === 'attention' ? 'error' : 'completed'] ||
        permission() !== 'granted') return
      try { send('ovbot:' + kind, { title: 'OpenVulcan Bot', body }, open) }
      catch { update({ permission: permission(), feedback: 'failed' }) }
    },
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
    snapshot: () => state,
    toggle(key: keyof Preferences) {
      const settings = { ...state.settings, [key]: !state.settings[key] }
      try { localStorage.setItem(storageKey, JSON.stringify(settings)) }
      catch { update({ feedback: 'unsaved' }); return }
      update({ settings, feedback: undefined, permission: permission() })
      if (key === 'enabled' && settings.enabled && state.permission === 'default') void request()
    },
    request, refresh,
    test() {
      refresh()
      if (!state.settings.enabled || state.permission !== 'granted') return
      try { send('', { title: 'DeepSeek Harness', body: t('testBody') }) }
      catch { update({ feedback: 'failed' }) }
    },
    dispose() {
      disposed = true
      off()
      window.removeEventListener('storage', sync)
      window.removeEventListener('focus', refresh)
      clear()
      listeners.clear()
    },
  }
}
