import { useEffect, useId, useState, useSyncExternalStore } from 'react'
import { UsageMeter, usageMeterTone, usageResetDuration } from './usage-meter.tsx'
import type { Quota } from '../accounts/contracts.ts'
import type { UsageSpec } from '../model-catalog/runtime.ts'
import type { Translate } from './locales.ts'
import { ProviderIcon } from './icon.tsx'
import { UsageStore, windowFor } from './usage-store.ts'

function period(window: Quota['windows'][number], t: Translate) {
  const seconds = window.seconds
  if (!seconds) return t(window.slot)
  if (seconds % 86400 === 0) return seconds / 86400 + ' ' + t('days')
  if (seconds % 3600 === 0) return seconds / 3600 + ' ' + t('hours')
  return seconds.toLocaleString(t('languageTag')) + ' s'
}

function date(ms: number, t: Translate) {
  return new Date(ms).toLocaleString(t('languageTag'), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

interface Props {
  id: string
  spec?: UsageSpec
  store: UsageStore
  namespace?: string
  t: Translate
}

export function useUsage({ id, store, spec, namespace }: Props) {
  const key = JSON.stringify([id, spec, namespace])
  const snapshot = useSyncExternalStore(store.subscribe, () => store.snapshot(key))
  useEffect(() => {
    if (!spec || snapshot.pending) return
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
  return { ...snapshot, query: () => spec && void store.load(key, id, spec, namespace, true) }
}

type Window = Quota['windows'][number]
function summary(w: Window, t: Translate) {
  if (w.available === false) return t('inactive')
  if (w.unlimited) return t('unlimited')
  if (w.remaining !== undefined) return t('remaining') + ' ' + w.remaining.toLocaleString(t('languageTag')) + '%'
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

function Metric({ w, label, t, paired }: { w: Window; label: string; t: Translate; paired?: boolean }) {
  const percentage = w.available === false ? undefined : w.unlimited ? 100 : w.remaining
  const value = w.available === false ? t('inactive') : w.unlimited ? t('unlimited')
    : w.amount !== undefined && w.total !== undefined ? w.amount + ' / ' + w.total
    : percentage !== undefined ? percentage.toLocaleString(t('languageTag')) + '%' : summary(w, t)
  const tone = percentage === undefined ? undefined : usageMeterTone(percentage)
  const details = [w.name, period(w, t), summary(w, t), counts(w, t),
    w.reset && t('resetAt') + ' ' + date(w.reset, t), w.expires && t('expiresAt') + ' ' + date(w.expires, t)]
  return <div className="vk-usage-row" data-tone={tone} data-note={!tone || undefined}
    title={details.filter(Boolean).join(' · ')}>
    <span className="vk-usage-name">{label}</span>
    <span className="vk-usage-value">{value}</span>
    {percentage !== undefined && tone && <UsageMeter percentage={percentage} tone={tone}
      label={w.name + ' · ' + label + ' · ' + value} />}
    {!paired && (w.reset || w.expires) && <span className="vk-usage-reset">
      {w.reset ? t('resetAt') : t('expiresAt')} {usageResetDuration(String(w.reset ?? w.expires))}
    </span>}
  </div>
}

export function quotaBuckets(windows: Window[]) {
  const buckets = new Map<string, { name: string; rolling?: Window; weekly?: Window }>()
  for (const w of windows) {
    if (w.available === false || (w.slot !== 'rolling' && w.slot !== 'weekly')) continue
    const bucket = buckets.get(w.name) ?? { name: w.name }
    bucket[w.slot] = w
    buckets.set(w.name, bucket)
  }
  const order = (id: string) => id === 'general' ? 0 : id === 'video' ? 1 : 2
  return [...buckets.values()].sort((a, b) => order(a.name) - order(b.name) || a.name.localeCompare(b.name))
}

function Windows({ data, spec, t }: { data: Quota; spec: UsageSpec; t: Translate }) {
  if (spec.protocol !== 'minimax.v1') return data.windows.map((w, i) =>
    <Metric key={i} w={w} label={[w.name, period(w, t)].filter(Boolean).join(' · ')} t={t} />)
  return quotaBuckets(data.windows).map(({ name, rolling, weekly }) => {
    const reset = rolling?.reset ?? weekly?.reset
    const label = name === 'general' ? t('quotaGeneral') : name === 'video' ? t('quotaVideo') : name
    return <div className="vk-usage-bucket" key={name} data-long={label.length > 2 || undefined}>
      <span title={name}>{label}</span>
      {rolling ? <Metric w={rolling} label={t('remaining')} t={t} paired /> : <span />}
      {weekly ? <Metric w={weekly} label={t('quotaWeek')} t={t} paired /> : <span />}
      <span title={reset ? date(reset, t) : undefined}>{reset ? t('resetAt') + ' ' + usageResetDuration(String(reset)) : ''}</span>
    </div>
  })
}

export function AccountUsage({ t, spec, state: { data, error, pending } }: {
  t: Translate; spec?: UsageSpec; state: ReturnType<typeof useUsage>
}) {
  const balance = data && (balances(data) || (data.credits && data.credits + ' ' + t('credits')))
  const plan = data?.plan || (spec?.protocol === 'minimax.v1' ? 'Token Plan' : '—')
  return <section className={spec ? 'ov-quota vk-ms-usage' : 'vk-ms-usage'} aria-label={t('usage')}
    title={data && date(data.observed, t)} aria-busy={!!pending} data-usage={spec?.providerId}>
    <div className="vk-ms-usage-facts">
      <span>{t('membership')} <b>{plan}</b></span>
      <span>{t('balance')} <b className="ov-balance">{balance || '—'}</b></span>
    </div>
    {!spec && <span className="vk-ms-usage-note">{t('unsupportedUsage')}</span>}
    {pending && !data && <span className="vk-ms-usage-note">{t('loading')}</span>}
    {error && <span role="alert" className="vk-ms-account-error">{t(error)}</span>}
    {data?.available === false && <span className="vk-ms-usage-note">{t('usageUnavailable')}</span>}
    {spec?.card === 'windows' && data && <div className="vk-ms-usage-quota">
      <div className="vk-usage-windows" aria-live="polite"><Windows t={t} spec={spec} data={data} /></div>
    </div>}
  </section>
}

function UsageBar({ state: { data, error }, model, t, spec }: {
  state: ReturnType<typeof useUsage>; model: string; t: Translate; spec: UsageSpec
}) {
  if (!data) return <span>{error ? t('usageError') : '…'}</span>
  const w = windowFor(data, spec, model)
  return <span className="ov-reading">
    {w?.remaining !== undefined && <meter min={0} max={100} value={w.remaining} aria-label={period(w, t)} />}
    <span>{balances(data) ?? (w ? period(w, t) + ' · ' + summary(w, t) : data.available === false ? t('inactive') :
      data.credits ? data.credits + ' ' + t('credits') : t('usage'))}</span>
  </span>
}

function UsageWindow({ w, t }: { w: Window; t: Translate }) {
  const name = w.name === 'general' ? t('quotaGeneral') : w.name === 'video' ? t('quotaVideo') : w.name
  const label = [name, period(w, t)].filter(Boolean).join(' · ')
  const pct = w.available === false ? undefined : w.unlimited ? 100 : w.remaining
  const value = summary(w, t)
  const detail = [counts(w, t), w.reset && t('resetAt') + ' ' + date(w.reset, t),
    w.expires && t('expiresAt') + ' ' + date(w.expires, t)].filter(Boolean)
  return <div className="ov-tip-window">
    <div><span>{label}</span><strong>{value}</strong></div>
    {pct !== undefined && <UsageMeter percentage={pct} tone={usageMeterTone(pct)} label={label + ' · ' + value} />}
    {!!detail.length && <small>{detail.join(' · ')}</small>}
  </div>
}

export function UsageButton(props: Props & { model: string; name: string; label: string; service: string }) {
  const { id, name, service, label, spec, model, t } = props
  const tip = useId()
  const [open, setOpen] = useState(false)
  // The popover and dock must use the very same account snapshot.
  // 展开浮卡只显示底栏已有的账号快照，不重新发起用量查询。
  const state = useUsage(props)
  const { data, error, pending } = state
  const balance = data && (balances(data) || (data.credits && data.credits + ' ' + t('credits')))
  const title = name === label ? name : name + ' · ' + label
  return <>
    <button type="button" className="ov-dock" data-ov-route={id} popoverTarget={tip}
      aria-label={[t('usage'), title, model].join(' · ')} onMouseDown={e => e.preventDefault()}>
      <ProviderIcon id={service} name={name} size={18} />
      <span className="ov-dock-label">{label}</span>
      {spec && <UsageBar t={t} spec={spec} state={state} model={model} />}
      <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true">
        <path d="m2.5 7.5 3.5-3.5 3.5 3.5" /></svg>
    </button>
    <section id={tip} className="ov-usage-tip" popover="auto" aria-label={t('usage')}
      onToggle={event => setOpen(event.newState === 'open')}>
      {open && <>
        <div className="ov-tip-head">
          <ProviderIcon id={service} name={name} size={28} />
          <div><strong>{title}</strong><small>{model}</small></div>
          {data?.plan && <span>{data.plan}</span>}
        </div>
        {!spec ? <small>{t('unsupportedUsage')}</small> : error ? <small role="alert">{t(error)}</small>
          : !data ? <small>{t('loading')}</small> : <>
            {balance && <div className="ov-tip-balance"><span>{t('balance')}</span><strong>{balance}</strong></div>}
            {data.available === false && <small>{t('usageUnavailable')}</small>}
            {data.windows.map((w, i) => <UsageWindow key={i} w={w} t={t} />)}
            <small className="ov-tip-time" aria-busy={!!pending}>
              <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
                <circle cx="8" cy="8" r="6.5" /><path d="M8 3.5V8l3 1.5" />
              </svg>{date(data.observed, t)}
            </small>
          </>}
      </>}
    </section>
  </>
}
