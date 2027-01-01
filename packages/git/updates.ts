import { useEffect, useRef } from 'react'
import { gitPath, type Query, type Revision, type Update } from './contracts.ts'

export async function api<T>(body: Query | { action: 'state' }, signal: AbortSignal): Promise<T> {
  const res = await fetch(gitPath, {
    method: 'POST',
    signal,
    cache: 'no-store',
    redirect: 'error',
    headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) throw Error((await res.json()).issue)
  return res.json()
}

// Desktop drains admitted HTTP requests before stopping the Host. Release
// long polls at the install prompt, never abort explicit user operations.
// 桌面更新会等待未结束的 HTTP 请求。安装确认期间暂停长轮询，用户发起的操作继续执行。
type Installation = { phase: string }
type Desktop = {
  updates?: {
    status(): Promise<Installation>
    subscribe(fn: (state: Installation) => void): () => void
  }
}
const watchers = new Set<(paused: boolean) => void>()
let installing = false
export function bindDesktopUpdates() {
  const updates = (window as Window & { dshDesktop?: Desktop }).dshDesktop?.updates
  if (!updates?.subscribe) return () => {}
  let received = false
  const change = ({ phase }: Installation) => {
    received = true
    if (installing === (phase === 'installing')) return
    installing = phase === 'installing'
    for (const watcher of watchers) watcher(installing)
  }
  const off = updates.subscribe(change)
  void updates
    .status()
    .then((state) => {
      if (!received) change(state)
    })
    .catch(() => {})
  return () => {
    received = true
    off()
    installing = false
  }
}

// Keep a revision cursor across temporary pauses. The server owns the clock,
// so multiple windows and reconnects cannot accelerate repository reads.
// 视图只提交游标，合并和限速由宿主处理。临时暂停时保留最后消费的版本。
export function useUpdates(
  sessionId: string,
  repo: number,
  active: boolean,
  initial: Revision | undefined,
  onUpdate: (next: Update, previous?: Revision) => void,
  mode: 'wait' | 'summary' | 'review' = 'wait',
) {
  const listener = useRef(onUpdate)
  listener.current = onUpdate
  const last = useRef<Revision | undefined>(undefined)
  useEffect(() => {
    last.current = undefined
  }, [sessionId, repo])
  useEffect(() => {
    if (!active) return
    const action = mode === 'review' ? 'wait' : mode
    let connection: AbortController | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    const pause = () => {
      clearTimeout(retry)
      connection?.abort()
    }
    async function listen(resume: boolean) {
      pause()
      if (document.hidden || installing) return
      const { signal } = (connection = new AbortController())
      try {
        while (!signal.aborted) {
          const since = last.current ?? initial
          const value = await api<Update>(
            { sessionId, repo, action, since, resume: mode !== 'review' && resume },
            signal,
          )
          if (signal.aborted) return
          resume = false
          const rev = value.revision
          last.current = rev
          if (
            (!since && action === 'summary') ||
            (since &&
              (since.id !== rev.id ||
                since.work !== rev.work ||
                (mode !== 'review' && since.sweep !== rev.sweep) ||
                (mode === 'wait' && since.warning !== rev.warning)))
          )
            listener.current(value, since)
        }
      } catch (e) {
        if (
          !signal.aborted &&
          !(e instanceof Error && ['not-git', 'inactive-session', 'unavailable'].includes(e.message))
        )
          retry = setTimeout(() => void listen(true), 10000)
      }
    }
    const visibility = () => {
      if (document.hidden) pause()
      else void listen(true)
    }
    const focus = () => {
      if (!document.hidden) void listen(true)
    }
    const installation = (paused: boolean) => (paused ? pause() : void listen(true))
    watchers.add(installation)
    if (initial) last.current = initial
    // Skip transient panel mounts during session switches.
    // 快速切换会话时，不为短暂出现的环境面板读取差异。
    if (action === 'summary') retry = setTimeout(() => void listen(false), 350)
    else void listen(false)
    document.addEventListener('visibilitychange', visibility)
    if (mode !== 'review') window.addEventListener('focus', focus)
    return () => {
      pause()
      watchers.delete(installation)
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [sessionId, repo, active, initial, mode])
}
