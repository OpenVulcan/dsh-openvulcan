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

// Keep a revision cursor across temporary pauses. The server owns the clock,
// so multiple windows and reconnects cannot accelerate repository reads.
// 视图只提交游标，合并和限速由宿主处理。临时暂停时保留最后消费的版本。
export function useUpdates(
  sessionId: string,
  repo: number,
  active: boolean,
  initial: Revision | undefined,
  onUpdate: (next: Update, previous?: Revision) => void,
  action: 'wait' | 'summary' = 'wait',
) {
  const listener = useRef(onUpdate)
  listener.current = onUpdate
  const last = useRef<Revision | undefined>(undefined)
  useEffect(() => {
    last.current = undefined
  }, [sessionId, repo])
  useEffect(() => {
    if (!active) return
    let connection: AbortController | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    const pause = () => {
      clearTimeout(retry)
      connection?.abort()
    }
    async function listen(resume: boolean) {
      pause()
      if (document.hidden) return
      const { signal } = (connection = new AbortController())
      try {
        while (!signal.aborted) {
          const since = last.current ?? initial
          const value = await api<Update>({ sessionId, repo, action, since, resume }, signal)
          if (signal.aborted) return
          resume = false
          const rev = value.revision
          last.current = rev
          if (
            action === 'summary' ||
            (since && (since.id !== rev.id || since.work !== rev.work || since.warning !== rev.warning))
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
    if (initial) last.current = initial
    // Skip transient panel mounts during session switches.
    // 快速切换会话时，不为短暂出现的环境面板读取差异。
    if (action === 'summary') retry = setTimeout(() => void listen(false), 350)
    else void listen(false)
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('focus', focus)
    return () => {
      pause()
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [sessionId, repo, active, initial, action])
}
