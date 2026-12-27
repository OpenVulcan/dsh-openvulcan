import { useEffect, useSyncExternalStore } from 'react'
import { DialogPill, dialogCss } from 'openvulcan:stat-pill'
import { UsageMeter, usageMeterTone, usageResetDuration } from './usage-meter.tsx'
import type { Quota, AccountUsageSpec as UsageSpec } from '../accounts/contracts.ts'
import type { Translate } from './locales.ts'
import { ProviderIcon } from './icon.tsx'
import { UsageStore, walletLabel, windowFor } from './usage-store.ts'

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
  if (data.bonusWallets) return walletLabel(data.balances)
  return data.balances?.map(b => b.currency + ' ' + b.amount).join(' · ')
}

function balanceLabel(data: Quota, t: Translate) {
  return balances(data) || (data.credits?.trim() && data.credits + ' ' + t('credits'))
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
  const balance = spec && data && balanceLabel(data, t)
  const plan = spec && data?.plan?.trim()
  const bonus = walletLabel(data?.bonusWallets)
  return <section className={spec ? 'ov-quota vk-ms-usage' : 'vk-ms-usage'} aria-label={t('usage')}
    title={data && date(data.observed, t)} aria-busy={!!pending} data-usage={spec?.providerId}>
    {(plan || balance || bonus) && <div className="vk-ms-usage-facts">
      {plan && <span>{t('membership')} <b>{plan}</b></span>}
      {balance && <span>{t(data?.bonusWallets ? 'topUpBalance' : 'balance')} <b className="ov-balance">{balance}</b></span>}
      {bonus && <span>{t('bonusBalance')} <b className="ov-balance">{bonus}</b></span>}
    </div>}
    {spec?.protocol === 'stepfun.v1' && data?.windows.some(w => w.name === 'subscription') &&
      <span className="vk-ms-usage-note">{t('stepCap')}</span>}
    {data?.partial && <span className="vk-ms-usage-note">{t('stepPartial')}</span>}
    {!spec && <span className="vk-ms-usage-note">{t('unsupportedUsage')}</span>}
    {pending && !data && <span className="vk-ms-usage-note">{t('loading')}</span>}
    {error && <span role="alert" className="vk-ms-account-error">{t(error)}</span>}
    {data?.available === false && <span className="vk-ms-usage-note">{t('usageUnavailable')}</span>}
    {spec?.card === 'windows' && data && data.windows.length > 0 && <div className="vk-ms-usage-quota">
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
    <span>{balances(data) || walletLabel(data.bonusWallets) || (w ? period(w, t) + ' · ' + summary(w, t) : data.available === false ? t('inactive') :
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
  return <>
    <dt>{label}</dt><dd>{value}</dd>
    {(pct !== undefined || detail.length > 0) && <dd className="ov-tip-window">
      {pct !== undefined && <UsageMeter percentage={pct} tone={usageMeterTone(pct)} label={label + ' · ' + value} />}
      {!!detail.length && <small>{detail.join(' · ')}</small>}
    </dd>}
  </>
}

export function UsageButton(props: Props & { model: string; name: string; label: string; service: string }) {
  const { id, name, service, label, spec, model, t } = props
  // Opening the dialog reads the same snapshot as the dock, without another request.
  // 展开浮卡只显示底栏已有的账号快照，不重新发起用量查询。
  const state = useUsage(props)
  const { data, error, pending } = state
  const balance = data && balanceLabel(data, t)
  const bonus = walletLabel(data?.bonusWallets)
  const account = name === label ? undefined : label
  return <DialogPill stat="openvulcan" title={name} titleValue={account}
    text={[t('usage'), name, account, model].filter(Boolean).join(' · ')}
    icon={<ProviderIcon id={service} name={name} size={18} />}
    label={<span className="ov-dock" data-ov-route={id}>
      <span className="ov-dock-label">{label}</span>
      {spec && <UsageBar t={t} spec={spec} state={state} model={model} />}
    </span>}>
    <dl className={dialogCss.details} data-ov-usage-tip="" aria-busy={!!pending}>
      <dt>{t('modelName')}</dt><dd className={dialogCss.route}>{model}</dd>
      {!spec || error || !data ? <>
        <dt>{t('usage')}</dt>
        <dd role={error ? 'alert' : undefined}>{!spec ? t('unsupportedUsage') : error ? t(error) : t('loading')}</dd>
      </> : <>
        {data.plan && <><dt>{t('membership')}</dt><dd>{data.plan}</dd></>}
        {balance && <><dt>{t(data.bonusWallets ? 'topUpBalance' : 'balance')}</dt><dd>{balance}</dd></>}
        {bonus && <><dt>{t('bonusBalance')}</dt><dd>{bonus}</dd></>}
        {data.available === false && <><dt>{t('usage')}</dt><dd>{t('usageUnavailable')}</dd></>}
        {data.windows.map((w, i) => <UsageWindow key={i} w={w} t={t} />)}
        <dt><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
          <circle cx="8" cy="8" r="6.5" /><path d="M8 3.5V8l3 1.5" />
        </svg></dt><dd><time dateTime={new Date(data.observed).toISOString()}>{date(data.observed, t)}</time></dd>
      </>}
    </dl>
  </DialogPill>
}
