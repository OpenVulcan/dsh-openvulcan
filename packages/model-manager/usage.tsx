import { useEffect, useSyncExternalStore } from 'react'
import type { Quota } from '../accounts/contracts.ts'
import type { UsageSpec } from '../model-catalog/runtime.ts'
import type { Translate } from './locales.ts'
import { UsageStore, windowFor } from './usage-store.ts'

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

interface Props {
  id: string
  spec: UsageSpec
  store: UsageStore
  namespace?: string
  t: Translate
}

function useUsage({ id, store, spec, namespace }: Props) {
  const key = JSON.stringify([id, spec, namespace])
  const snapshot = useSyncExternalStore(store.subscribe, () => store.snapshot(key))
  useEffect(() => {
    if (snapshot.pending) return
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      clearTimeout(timer)
      if (document.hidden) return
      const delay = (snapshot.next ?? 0) - Date.now()
      if (delay > 0) timer = setTimeout(schedule, delay)
      else void store.load(key, id, spec, namespace)
    }
    schedule()
    document.addEventListener('visibilitychange', schedule)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', schedule) }
  }, [snapshot, store, spec, id, key, namespace])
  return { ...snapshot, query: () => void store.load(key, id, spec, namespace, true) }
}

type Window = Quota['windows'][number]
function summary(w: Window, t: Translate) {
  if (w.available === false) return t('inactive')
  if (w.unlimited) return t('unlimited')
  if (w.remaining !== undefined) return t('remaining') + ' ' + w.remaining.toLocaleString() + '%'
  if (w.amount !== undefined) return t('remaining') + ' ' + w.amount
  return w.used !== undefined ? t('used') + ' ' + w.used : '—'
}

function counts(w: Window, t: Translate) {
  if (w.amount === undefined || w.total === undefined) return
  const unit = w.unit === 'USD' ? 'USD' : w.unit ? t(w.unit) : ''
  return w.amount + ' / ' + w.total + (unit ? ' ' + unit : '')
}

function balances(data: Quota) {
  return data.balances?.map(b => b.currency + ' ' + b.amount).join(' · ')
}

export function AccountUsage(props: Props) {
  const { t, spec } = props
  const { data, error, pending, query } = useUsage(props)
  return <section className="ov-quota" aria-label={t('usage')} aria-busy={!!pending} data-usage={spec.providerId}>
    <div className="ov-actions">
      <strong>{t(spec.card === 'balance' ? 'balance' : 'usage')}</strong>
      {data?.plan && <span className="ov-badge">{data.plan}</span>}
      {data?.credits && <span>{data.credits} {t('credits')}</span>}
      {data?.balances && <strong className="ov-balance">{balances(data)}</strong>}
      {data && <small>{date(data.observed)}</small>}
      <button type="button" disabled={pending} onClick={query}>
        {pending ? '…' : t(data ? 'refreshUsage' : 'queryUsage')}
      </button>
    </div>
    {error && <p role="alert">{t(error)}</p>}
    {data?.available === false && <p>{t('usageUnavailable')}</p>}
    {spec.card === 'windows' && <div className="ov-meters" aria-live="polite">
      {data?.windows.map((w, i) => <div key={i}>
        <div><span>{w.name} · {period(w, t)}</span><strong>{summary(w, t)}</strong></div>
        {w.remaining !== undefined && <meter min={0} max={100} value={w.remaining}
          aria-label={w.name + ' ' + period(w, t)} />}
        <div>{counts(w, t) && <small>{counts(w, t)}</small>}
          {w.reset && <small>{t('resetAt')} · {date(w.reset)}</small>}
          {w.expires && <small>{t('expiresAt')} · {date(w.expires)}</small>}</div>
      </div>)}
    </div>}
  </section>
}

export function UsageBar(props: Props & { model: string }) {
  const { t, spec, model } = props
  const { data, error } = useUsage(props)
  if (!data) return <span title={error && t(error)}>{error ? t('usageError') : '…'}</span>
  const w = windowFor(data, spec, model)
  const balance = balances(data)
  const tooltip = [data.plan, balance, ...data.windows.map(item => [
    item.name, period(item, t), summary(item, t), counts(item, t),
    item.reset && t('resetAt') + ' ' + date(item.reset),
    item.expires && t('expiresAt') + ' ' + date(item.expires),
  ].filter(Boolean).join(' · ')), date(data.observed)].filter(Boolean).join('\n')
  return <span title={tooltip} className="ov-reading">
    {w?.remaining !== undefined && <meter min={0} max={100} value={w.remaining} aria-label={period(w, t)} />}
    <span>{balance ?? (w ? period(w, t) + ' · ' + summary(w, t) : data.available === false ? t('inactive') :
      data.credits ? data.credits + ' ' + t('credits') : t('usage'))}</span>
  </span>
}
