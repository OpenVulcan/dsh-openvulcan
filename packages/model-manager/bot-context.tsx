import { contextParts } from '../usage/estimates.ts'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ContextDetails, statStyles } from 'openvulcan:context-meter'
import { createPortal } from 'react-dom'
import { afterCompression, currentThreshold, formatNode, hostPressure, inlinePressure, serviceFor, type CompressionSample, type Thresholds } from '../core/thresholds.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import { chatWindow } from '../collaboration/assistant/core/context-window.ts'
import type { Props } from './account-picker.tsx'
import { fetchDetails } from './details.tsx'
import { QuickNodes } from './threshold-dock.tsx'

export type ContextRow = {
  session: string; name: string; model: { provider: string; model: string }
  native?: boolean; used?: number; window?: number; estimated?: boolean
  breakdown?: { systemTokens: number; toolsTokens: number; messageTokens: number }
  feedback?: CompressionSample
  retained?: number; summarized?: boolean; compacting?: boolean; recovered?: boolean; partial?: boolean
}
type Params = { rows: ContextRow[]; controls: (session: string, directory: Props['modelDirectory']) => Props
  t: (key: string) => string }

export function BotContext({ rows, controls, t }: Params) {
  // Freeze the speaker while editing. A peer can finish or start compacting at any time.
  const [chosen, setChosen] = useState('')
  const pinned = rows.find(row => row.session === chosen)
  useEffect(() => { if (chosen && !pinned) setChosen('') }, [chosen, pinned])
  const speaker = pinned ?? rows.find(row => row.compacting) ??
    rows.reduce((a, b) => (a.used ?? 0) / (a.window || 1) >= (b.used ?? 0) / (b.window || 1) ? a : b)
  const current = speaker.model
  const props = controls(speaker.session, {
    store: { subscribe: () => () => {}, getSnapshot: () => ({ current, groups: [], pending: null }) },
    select: async () => ({ ok: false }),
  })
  return <Indicator key={JSON.stringify([speaker.session, current.provider, current.model])}
    {...{ speaker, props, rows, t, setChosen }} open={!!pinned} />
}

function Indicator({ speaker, props, rows, t, setChosen, open }: Pick<Params, 'rows' | 't'> & {
  open: boolean
  speaker: ContextRow; props: Props; setChosen: (id: string) => void
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const [limit, setLimit] = useState(speaker.window)
  const [saved, setSaved] = useState<Thresholds>()
  const prefs = useSyncExternalStore(useCallback(fn => props.preferences.subscribe(fn), [props.preferences]),
    () => props.preferences.getSnapshot()).value
  const accounts = useSyncExternalStore(useCallback(fn => props.directory.subscribe(fn), [props.directory]),
    () => props.directory.getSnapshot())
  const { provider, model } = speaker.model
  useEffect(() => {
    const abort = new AbortController()
    if (speaker.window) setLimit(speaker.window)
    void fetchDetails(provider, model, abort.signal).then(info => {
      if (!abort.signal.aborted && info.contextWindow) setLimit(info.contextWindow)
    }).catch(() => {})
    return () => abort.abort()
  }, [model, provider, speaker.window, prefs?.thresholdDefaults])
  useEffect(() => { setSaved(undefined) }, [prefs])
  useLayoutEffect(() => {
    const el = panel.current, anchor = trigger.current
    if (!open || !el || !anchor) return
    const place = () => {
      const rect = anchor.getBoundingClientRect()
      el.style.left = Math.max(8, Math.min(rect.right - el.offsetWidth + 36, innerWidth - el.offsetWidth - 8)) + 'px'
      el.style.top = Math.max(8, Math.min(rect.top - el.offsetHeight - 8, innerHeight - el.offsetHeight - 8)) + 'px'
    }
    const outside = (e: Event) => {
      if (!el.contains(e.target as Node) && !anchor.contains(e.target as Node)) setChosen('')
    }
    // A successful save can disable/remove the focused button and leave focus on body.
    const dismiss = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
      if (e.target !== document.body && !el.contains(e.target as Node) && !anchor.contains(e.target as Node)) return
      e.preventDefault()
      e.stopPropagation()
      setChosen('')
      anchor.focus({ preventScroll: true })
    }
    const observer = new ResizeObserver(place)
    observer.observe(el)
    place()
    el.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    window.addEventListener('keydown', dismiss, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      window.removeEventListener('keydown', dismiss, true)
    }
  }, [open])
  const title = t('context.title')
  const service = serviceFor(provider, accounts)
  const route = service + '/' + model
  const config = saved ?? prefs ?? {}
  const node = currentThreshold(config, speaker.session, route, limit)
  const host = limit && Math.max(0, Math.floor(hostPressure(limit)))
  const feedback = speaker.feedback?.window === limit && speaker.feedback?.provider === provider &&
    speaker.feedback.model === model && !(speaker.native && service === planId) ? speaker.feedback : undefined
  const active = !limit ? 0 : !speaker.native ? chatWindow(limit, node, feedback).threshold
    : service === planId ? inlinePressure(limit, node || prefs?.compactThreshold)
    : host ? Math.min(host, node || afterCompression(host, limit, feedback)) : node
  const ratio = limit ? (speaker.used ?? 0) / limit : 0
  const percent = !limit || speaker.used == null ? '—' : ratio > 0 && ratio < .01 ? '<1%' : Math.round(ratio * 100) + '%'
  const numbers = (speaker.estimated && speaker.used ? '≈' : '') + (speaker.used?.toLocaleString() ?? '—') + ' / ' + (limit?.toLocaleString() ?? '—')
  const label = title + ' · ' + speaker.name + ' · ' + numbers
  const locked = config.thresholdSessions?.[speaker.session]?.route === route
  return <>
    <button ref={trigger} className="ov-bot-window-trigger" type="button" data-memory="bot-context"
      aria-label={label} aria-haspopup="dialog" aria-expanded={open} title={label} onClick={() => setChosen(open ? '' : speaker.session)}
      data-busy={speaker.compacting || undefined}>
      <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
        <circle cx="10" cy="10" r="7.5" opacity=".25" />
        <circle cx="10" cy="10" r="7.5" pathLength="100" strokeDasharray={String(speaker.compacting ? 60 : Math.min(100, ratio * 100)) + ' 100'} transform="rotate(-90 10 10)" />
      </svg>
      <span>{speaker.compacting ? t('context.busy') : percent}</span>
      {locked && node > 0 && <b>{formatNode(node, '')}</b>}
    </button>
    {open && createPortal(<div ref={panel} tabIndex={-1} className="ov-bot-window-popover" role="dialog"
      aria-label={title}>
      <style>{statStyles}</style>
      {rows.length > 1 && <select aria-label={t('context.member')} value={speaker.session}
        onChange={e => setChosen(e.currentTarget.value)}>
        {rows.map(row => <option key={row.session} value={row.session}>{row.name} · {row.model.model}</option>)}
      </select>}
      {limit && speaker.used != null ? <ContextDetails
        context={{ usedTokens: speaker.used, contextWindow: limit }} breakdown={contextParts(speaker.used, speaker.breakdown)}
        percent={Math.min(100, ratio * 100)} reading={percent}
        t={(key, args) => key === 'context.aria' ? t('context.used') + ' ' + args?.percent :
          key === 'number.thousand' ? args?.value + 'K' : key === 'number.million' ? args?.value + 'M' : t(key)}
        marker={!!active && <i aria-hidden="true" style={{ left: Math.min(100, active / limit * 100) + '%' }} />} />
        : <><header><span>{t('context.unused')}</span><span>{numbers}</span></header>
          {!!limit && !!active && <div className="ov-bot-window-track" style={{ height: 4, background: 'var(--dsw-alias-interactive-bg-hover)' }}>
            <i aria-hidden="true" style={{ left: Math.min(100, active / limit * 100) + '%' }} /></div>}</>}
      <details open={!!feedback}><summary>{model} · {t(feedback && !node ? 'context.adaptive' : 'context.threshold')} {formatNode(active, props.translate('autoAux'))}</summary>
      <header><span>{numbers} tokens</span>{!speaker.native && <span>{t(speaker.used == null ? 'context.unused' : 'context.last')}</span>}</header>
      {feedback && <small data-memory="compression-feedback">{t('context.previous')} · ≈{feedback.before.toLocaleString()} → {feedback.after.toLocaleString()} tokens</small>}
      <small>{t(feedback && !node ? 'context.adaptive' : 'context.threshold')} · {speaker.native && !!active && '≈'}{formatNode(active, props.translate('autoAux'))}
        {speaker.native && ' · ' + t('context.native')}</small>
      {(speaker.summarized || !!speaker.retained) && <small>{t('context.retained')} {speaker.retained ?? 0}
        {speaker.summarized && ' · ' + t('context.summary')}</small>}
      {speaker.partial && <small>{t(speaker.recovered ? 'context.retry' : 'context.partial')}</small>}
      </details>
      {limit && <QuickNodes props={props} model={speaker.model} windowSize={limit} onSaved={setSaved} />}
    </div>, document.body)}
  </>
}
