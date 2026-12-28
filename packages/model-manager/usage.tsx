import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { DialogPill, dialogCss } from 'openvulcan:stat-pill'
import { UsageMeter, usageMeterTone, usageResetDuration } from './usage-meter.tsx'
import type { AccountSource, Quota, AccountUsageSpec as UsageSpec } from '../accounts/contracts.ts'
import type { Translate } from './locales.ts'
import { ProviderIcon } from './icon.tsx'
import { money, stepPlanCounts, UsageStore, walletLabel, windowFor } from './usage-store.ts'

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

function balances(data: Quota, spec: UsageSpec) {
  if (spec.protocol === 'dsh-account') return walletLabel(data.balances)
  if (spec.protocol === 'open-design.v1' || spec.protocol === 'deepseek.v1') {
    return data.balances?.map(b => money(b.amount) + ' ' + b.currency).join(' · ')
  }
  return data.balances?.map(b => b.currency + ' ' + b.amount).join(' · ')
}

function providerInfo(source: AccountSource | undefined, t: Translate) {
  if (source?.tokenPlan) {
    return { plan: 'Token Plan', url: source.id.endsWith('-cn')
      ? 'https://bailian.console.aliyun.com/' : 'https://home.qwencloud.com/' }
  }
  if (source?.managed && source.id === 'tokenrhythm') {
    return { plan: t('providerManaged'), url: 'https://tokenrhythm.studio/account/recharge' }
  }
}

function metric(w: Window, spec: UsageSpec, t: Translate) {
  const span = period(w, t)
  const quota = t('quotaWindow').replace('{period}', span)
  if (spec.protocol === 'open-design.v1') return { label: 'Design Plan · ' + quota, compact: summary(w, t) }
  if (spec.protocol === 'go.v1') {
    const label = w.slot === 'monthly' ? t('monthlyQuota') : w.slot === 'weekly' ? t('weeklyQuota') : quota
    const compact = w.amount !== undefined && w.total !== undefined ? money(w.amount) + ' / ' + money(w.total) + ' USD' : undefined
    return { label, compact }
  }
  return { label: [w.name, span].filter(Boolean).join(' · '),
    compact: spec.protocol === 'stepfun.v1' ? stepPlanCounts(w) : undefined }
}

function Metric({ w, label, t, paired, compact }: { w: Window; label: string; t: Translate; paired?: boolean; compact?: string }) {
  const percentage = w.available === false ? undefined : w.unlimited ? 100 : w.remaining
  const value = w.available === false ? t('inactive') : w.unlimited ? t('unlimited')
    : w.amount !== undefined && w.total !== undefined ? compact ?? w.amount + ' / ' + w.total
    : percentage !== undefined ? percentage.toLocaleString(t('languageTag')) + '%' : summary(w, t)
  const tone = percentage === undefined ? undefined : usageMeterTone(percentage)
  const details = [paired ? period(w, t) : label, summary(w, t), counts(w, t),
    w.standardCredits && t('qwenStandard') + ' ' + w.standardCredits.toLocaleString(t('languageTag')) + ' Credits',
    w.reset && t('resetAt') + ' ' + date(w.reset, t), w.expires && t('expiresAt') + ' ' + date(w.expires, t)]
  return <div className="vk-usage-row" data-tone={tone} data-note={!tone || undefined}
    title={details.filter(Boolean).join(' · ')}>
    <span className="vk-usage-name">{label}</span>
    <span className="vk-usage-value">{value}</span>
    {percentage !== undefined && tone && <UsageMeter percentage={percentage} tone={tone}
      label={[paired && w.name, label, value].filter(Boolean).join(' · ')} />}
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
    <Metric key={i} w={w} t={t} {...metric(w, spec, t)} />)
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

export function AccountUsage({ t, source, spec, state: { data, error, pending }, children }: {
  t: Translate; source?: AccountSource; spec?: UsageSpec; state: ReturnType<typeof useUsage>; children?: ReactNode
}) {
  const personal = spec?.protocol === 'qianwen-personal'
  const info = !spec && providerInfo(source, t)
  const prepaid = spec?.protocol === 'deepseek.v1' || spec?.protocol === 'dsh-account'
  const balance = spec && data && (balances(data, spec) || (data.credits?.trim() && data.credits + ' ' + t('credits')))
  const plan = prepaid ? t('nonPlan') : info ? info.plan : data?.plan?.trim() ?? (personal ? 'Token Plan' : undefined)
  const bonus = walletLabel(data?.bonusWallets)
  const balanceKey = spec?.protocol === 'open-design.v1' ? 'premiumBalance' : bonus ? 'topUpBalance' : 'balance'
  return <section className={spec ? 'ov-quota vk-ms-usage' : 'vk-ms-usage'} aria-label={t('usage')}
    title={data && date(data.observed, t)} aria-busy={!!pending} data-usage={spec?.providerId}>
    {(plan || balance || bonus) && <div className="vk-ms-usage-facts">
      {plan && <span>{t(prepaid ? 'accountType' : 'membership')} <b>{plan}</b></span>}
      {data?.planExpires && <span title={date(data.planExpires, t)}>{t('expiresAt')} <b>
        {new Date(data.planExpires).toLocaleDateString(t('languageTag'))}</b></span>}
      {balance && <span>{t(balanceKey)} <b className="ov-balance">{balance}</b></span>}
      {bonus && <span>{t('bonusBalance')} <b className="ov-balance">{bonus}</b></span>}
    </div>}
    {spec?.protocol === 'stepfun.v1' && data?.windows.some(w => w.name === 'subscription') &&
      <span className="vk-ms-usage-note">{t('stepCap')}</span>}
    {data?.partial && <span className="vk-ms-usage-note">{t('stepPartial')}</span>}
    {!spec && <span className="vk-ms-usage-note">{t('unsupportedUsage')}
      {info && <> <a href={info.url} target="_blank" rel="noreferrer">{t('officialUsage')} ↗</a></>}
    </span>}
    {pending && !data && <span className="vk-ms-usage-note">{personal ? '…' : t('loading')}</span>}
    {error === 'qwenNotLinked' ? !children && <span className="vk-ms-usage-note">{t(error)}</span>
      : error && <span role="alert" className="vk-ms-account-error">{t(error)}</span>}
    {data?.available === false && <span className="vk-ms-usage-note">{t('usageUnavailable')}</span>}
    {spec?.card === 'windows' && data && data.windows.length > 0 && <div className="vk-ms-usage-quota">
      <div className="vk-usage-windows" aria-live="polite"><Windows t={t} spec={spec} data={data} /></div>
    </div>}
    {children}
  </section>
}

function UsageBar({ state: { data, error }, model, t, spec }: {
  state: ReturnType<typeof useUsage>; model: string; t: Translate; spec: UsageSpec
}) {
  if (error === 'qwenNotLinked') return null
  if (!data) return <span>{error ? t('usageError') : '…'}</span>
  const w = windowFor(data, spec, model)
  return <span className="ov-reading">
    {w?.remaining !== undefined && <meter min={0} max={100} value={w.remaining} aria-label={period(w, t)} />}
    <span>{balances(data, spec) || walletLabel(data.bonusWallets) || (w ? period(w, t) + ' · ' + summary(w, t) : data.available === false ? t('inactive') :
      data.credits ? data.credits + ' ' + t('credits') : t('usage'))}</span>
  </span>
}

export function UsageButton(props: Props & {
  model: string; name: string; label: string; service: string; source?: AccountSource; openModels: () => void
}) {
  const { id, name, service, label, spec, model, t } = props
  // Opening the dialog reads the same snapshot as the dock, without another request.
  // 展开浮卡只显示底栏已有的账号快照，不重新发起用量查询。
  const state = useUsage(props)
  const [panel, closePanel] = useState(0)
  const { data, pending } = state
  const account = name === label ? undefined : label
  return <DialogPill key={panel} stat="openvulcan" title={name} titleValue={account}
    text={[t('usage'), name, account, model].filter(Boolean).join(' · ')}
    icon={<ProviderIcon id={service} name={name} size={18} />}
    label={<span className="ov-dock" data-ov-route={id}>
      <span className="ov-dock-label">{label}</span>
      {spec && <UsageBar t={t} spec={spec} state={state} model={model} />}
    </span>}>
    <div data-ov-usage-tip="" aria-busy={!!pending}>
      <dl className={dialogCss.details}>
        <dt>{t('modelName')}</dt><dd className={dialogCss.route}>{model}</dd>
      </dl>
      <AccountUsage source={props.source} state={state} spec={spec} t={t} />
      <div className="ov-usage-actions">
        {data && <time dateTime={new Date(data.observed).toISOString()}>{date(data.observed, t)}</time>}
        {spec && state.error !== 'qwenNotLinked' && <button type="button" disabled={!!pending} onClick={state.query}>{t('refreshUsage')}</button>}
        <button type="button" onClick={() => { closePanel(n => n + 1); props.openModels() }}>{t('nav')}</button>
      </div>
    </div>
  </DialogPill>
}
