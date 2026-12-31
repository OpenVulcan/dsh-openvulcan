import { useState } from 'react'
import type { MediaPrice, MediaRule, MediaUnit } from '../model-catalog/pricing.ts'
import { ProviderIcon } from '../model-manager/icon.tsx'
import { money, type Exchange, type Text } from './components.tsx'
import { unitScale } from './media-price.ts'
import type { Row } from './report.ts'

export function mediaAction(action: string, t: Text['t']) {
  return t(('action_'+action) as Parameters<Text['t']>[0]) || action
}
const label = (unit: MediaUnit, t: Text['t']) => t(`meter_${unit}`) + (unitScale(unit) === 1 ? '' : ' / 1M')

function conditions(r: MediaRule,t:Text['t']) {
  const parts = [...r.services ?? []]
  const when = r.when ?? {}
  if (when.action) parts.push(mediaAction(when.action,t))
  if (when.resolution) parts.push(when.resolution.toUpperCase())
  if (when.mode) parts.push(when.mode)
  for (const key of ['duration','minPixels','maxPixels','minInput','maxInput'] as const)
    if (when[key] !== undefined) parts.push(t(key)+' '+when[key]!.toLocaleString())
  for (const key of ['videoInput','layers','reference'] as const)
    if (when[key] !== undefined) parts.push(t(key === 'reference' ? 'referenceAudio' : key)+' '+t(when[key]?'yesMedia':'noMedia'))
  if (r.from) parts.push('≥ '+new Date(r.from).toISOString().slice(0,10)+' UTC')
  if (r.until) parts.push('< '+new Date(r.until).toISOString().slice(0,10)+' UTC')
  if (r.freeImages) parts.push(t('freeImages')+' '+r.freeImages)
  if (r.minimum) parts.push(t('minBill')+' '+r.minimum+' '+r.currency)
  if (r.roundSeconds) parts.push(t('roundSeconds'))
  return parts.join(' · ') || t('base')
}

export function MediaRow({ price, t }: Text & {price:MediaPrice}) {
  const [expanded,toggle] = useState(false)
  const first = price.rules[0]
  const units = Object.keys(first?.rates ?? {}) as MediaUnit[]
  const uniform = units.every(k=>unitScale(k)===1e6)
  return <tbody className="ou-price">
    <tr className="ou-price-row" data-expanded={expanded} onClick={()=>toggle(!expanded)}>
      <td><button type="button" aria-expanded={expanded}>
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4">
          <path d="M6 3.5 10.5 8 6 12.5"/>
        </svg>{price.name}
      </button></td>
      <td><span className="ou-brand"><ProviderIcon id={price.id.split('/')[0]!} name={price.publisher} size={20}/>{price.publisher}</span></td>
      <td>{units.map(k=>t(`meter_${k}`)).join(' · ') || price.pending?.map(a=>mediaAction(a,t)).join(' · ')}</td>
      <td>{!first ? t('mediaPending') : price.rules.length===1 && !price.pending ? first.currency+' '+units.map(k=>first.rates[k]+(uniform || unitScale(k)===1?'':' / 1M')).join(' · ')+(uniform?' / 1M':'')
        : price.rules.length+' · '+t('conditions')}</td>
    </tr>
    {expanded && <tr className="ou-expanded"><td colSpan={4}><div className="ou-price-details">
      <div className="ou-line ou-price-meta"><b>{price.id}</b>{price.aliases?.join(' · ')}
        <div className="ou-line ou-push">{price.urls.map(url=><a key={url} href={url} className="ou-link" target="_blank" rel="noreferrer">
          {new URL(url).hostname} ↗</a>)}</div>
      </div>
      <table className="ou-levels"><thead><tr><th>{t('conditions')}</th><th>{t('meterUnit')}</th></tr></thead><tbody>
        {price.pending?.map(a=><tr key={a}><td>{mediaAction(a,t)}</td><td>{t('mediaPending')}</td></tr>)}
        {price.rules.map((r,i)=><tr key={i}><td>{conditions(r,t)}</td><td>{r.currency} · {(Object.keys(r.rates) as MediaUnit[])
          .map(k=>label(k,t)+' × '+r.rates[k]).join(' · ')}</td></tr>)}
      </tbody></table>
    </div></td></tr>}
  </tbody>
}

export function MediaDetails({ row, fx, t }: Text & { row:Row; fx:Exchange }) {
  const { charge,media } = row
  if (!media) return null
  const billed = new Set(charge?.lines?.map(line=>line.unit))
  const extra = (Object.keys(media.amounts) as MediaUnit[]).filter(k=>!billed.has(k) && media.amounts[k])
  return <>
    <dl>
      <dt>{t('media')}</dt><dd>{mediaAction(media.action,t)} · {t(media.status==='failed'?'failedMedia':media.status)}</dd>
      <dt>{t('reference')}</dt><dd>{media.billing==='plan'?t('mediaPlan'):charge?.price?.id ?? t('none')}</dd>
      <dt>{t('conditions')}</dt><dd>{charge?.rule ? conditions(charge.rule,t) : media.resolution ?? '—'}</dd>
    </dl>
    <table><thead><tr><th>{t('quantityLabel')}</th><th>{t('meterUnit')}</th><th>{t('cost')}</th></tr></thead>
      <tbody>{charge?.lines?.map(l=><tr key={l.unit}><td>{t(`meter_${l.unit}`)} · {l.count?.toLocaleString(undefined,{maximumFractionDigits:6}) ?? '—'}</td>
        <td>{charge.rule?.currency} {l.rate}{unitScale(l.unit)>1?' / 1M':''}</td>
        <td>{money(row.cost==null || l.cost==null ? undefined:l.cost/row.divisor,fx)}</td></tr>)}
        {extra.map(k=><tr key={k}><td>{t(`meter_${k}`)} · {media.amounts[k]}</td><td>—</td><td>—</td></tr>)}
      </tbody></table>
    {media.status==='completed' && media.billing!=='plan' && row.cost==null &&
      <p>{t(charge?.missing==='pending'?'mediaPending':charge?.missing==='read'?'mediaCacheMissing':'mediaIncomplete')}</p>}
    <p>{t('mediaHelp')}</p>
  </>
}
