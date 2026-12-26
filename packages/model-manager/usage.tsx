import { useEffect, useRef, useState } from 'react'
import { usagePath, type Quota } from '../accounts/contracts.ts'
import type { NativeRemote } from '../harness/native.ts'
import type { Translate } from './locales.ts'

function period(window: Quota['windows'][number], t: Translate) {
  const seconds = window.seconds
  if (!seconds) return t(window.slot)
  if (seconds % 86400 === 0) return seconds / 86400 + ' ' + t('days')
  if (seconds % 3600 === 0) return seconds / 3600 + ' ' + t('hours')
  return seconds.toLocaleString() + ' s'
}

function date(ms: number) {
  return new Date(ms).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

export function CodexUsage({ id, t, remote }: { id: string; t: Translate; remote: NativeRemote }) {
  const [data, setData] = useState<Quota>()
  const [error, setError] = useState<'signInCodex' | 'usageFailed'>()
  const [pending, setPending] = useState(false)
  const request = useRef<AbortController | undefined>(undefined)
  useEffect(() => {
    const off = remote.$on('credentials/record-updated', () => setData(undefined))
    return () => { request.current?.abort(); off() }
  }, [id, remote])
  async function query() {
    request.current?.abort()
    const ctrl = new AbortController()
    request.current = ctrl
    setPending(true)
    setError(undefined)
    try {
      const response = await fetch(usagePath, { method: 'POST', redirect: 'error', cache: 'no-store',
        headers: { 'X-OpenVulcan': '1', 'X-OpenVulcan-Account': id }, signal: ctrl.signal })
      const value = response.ok ? await response.json() as Quota : undefined
      if (ctrl.signal.aborted) return
      setData(value)
      if (!value) setError(response.status === 401 ? 'signInCodex' : 'usageFailed')
    } catch {
      if (!ctrl.signal.aborted) { setData(undefined); setError('usageFailed') }
    } finally {
      if (!ctrl.signal.aborted) setPending(false)
    }
  }
  return <section className="ov-quota" aria-label={t('usage')} aria-busy={pending}>
    <div className="ov-actions">
      <strong>{t('usage')}</strong>
      {data?.plan && <span className="ov-badge">{data.plan}</span>}
      {data?.credits && <span>{data.credits} Credits</span>}
      {data && <small>{date(data.observed)}</small>}
      <button type="button" disabled={pending} onClick={() => void query()}>
        {pending ? '…' : t(data ? 'refreshUsage' : 'queryUsage')}
      </button>
    </div>
    {error && <p role="alert">{t(error)}</p>}
    <div className="ov-meters" aria-live="polite">
      {data?.windows.map((w, i) => <div key={i}>
        <div><span>{w.name} · {period(w, t)}</span>
          <strong>{t('remaining')} {w.remaining.toLocaleString()}%</strong></div>
        <meter min={0} max={100} value={w.remaining} aria-label={w.name + ' ' + period(w, t)} />
        {w.reset && <small>{t('resetAt')} · {date(w.reset)}</small>}
      </div>)}
    </div>
  </section>
}
