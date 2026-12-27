import { useLayoutEffect, useRef, useState } from 'react'
import type { Translate } from './locales.ts'
import type { Level } from './levels.ts'

type Props = {
  t: Translate
  levels: Level[]
  selected: number
  standard: number
  locked: boolean
  choose(index: number): void
}

export function ReasoningScale({ t, levels, selected, standard, locked, choose }: Props) {
  const block = useRef<HTMLDivElement>(null)
  const rail = useRef<HTMLDivElement>(null)
  const [preview, setPreview] = useState<number | null>(null)
  const shown = preview ?? selected
  const last = levels.length - 1
  const position = (index: number) => last > 0 ? index / last * 100 + '%' : '50%'
  function indexAt(x: number) {
    const box = rail.current?.getBoundingClientRect()
    if (!box?.width) return selected
    return Math.round(Math.min(1, Math.max(0, (x - box.left) / box.width)) * last)
  }

  // RC.1 owns the native effort row immediately after the model. Exclude it from
  // DSH's arrow-key walk only while its replacement is mounted in this menu.
  // RC.1 的原生等级行紧跟模型行，滑杆挂载期间临时将其移出菜单的方向键导航。
  useLayoutEffect(() => {
    const menu = block.current?.closest('[data-model-menu]')
    const native = menu?.querySelector<HTMLButtonElement>(
      ':scope > button[role=menuitem]:has(.ov-menu-model) + button[role=menuitem]:not([data-model-menu-pane])')
    if (!native || native.disabled || native.classList.contains('ov-picker-row')) return
    native.disabled = true
    native.dataset.ovReplaced = ''
    return () => { native.disabled = false; delete native.dataset.ovReplaced }
  }, [])

  const value = levels[shown]
  const original = levels[standard]
  if (!value || !original) return null
  const restore = t('restoreEffort') + ' · ' + original.name
  return <div className="ov-reasoning" ref={block}>
    <div className="vk-mr-block">
      <div className="vk-mr-head-row">
        <div className="vk-mr-heading">
          <span className="vk-mr-eyebrow">{t('effort')}</span>
          <strong className="vk-mr-title" aria-live="polite">{value.name}</strong>
        </div>
        <button type="button" className="vk-mr-reset" aria-label={restore} title={restore}
          disabled={locked || selected === standard} onClick={() => choose(standard)}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 2.6-6.4L3 8m0-5v5h5" />
          </svg>
        </button>
      </div>
      <div role="slider" tabIndex={0} className="vk-mr-slider" aria-label={t('effort')}
        aria-valuemin={0} aria-valuemax={last} aria-valuenow={shown} aria-valuetext={value.name}
        aria-disabled={locked} data-dragging={preview !== null || undefined}
        onKeyDown={e => {
          const index = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? selected + 1
            : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? selected - 1
            : e.key === 'Home' ? 0 : e.key === 'End' ? last : undefined
          if (index === undefined) return
          e.stopPropagation()
          e.preventDefault()
          if (!locked && levels[index]) choose(index)
        }}
        onPointerDown={e => {
          if (locked || e.button !== 0 || !e.isPrimary) return
          e.preventDefault()
          e.currentTarget.focus({ preventScroll: true })
          e.currentTarget.setPointerCapture(e.pointerId)
          setPreview(indexAt(e.clientX))
        }}
        onPointerMove={e => {
          if (e.currentTarget.hasPointerCapture(e.pointerId) && !locked) setPreview(indexAt(e.clientX))
        }}
        onLostPointerCapture={() => setPreview(null)}
        onPointerUp={e => {
          if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
          setPreview(null)
          if (!locked) choose(indexAt(e.clientX))
        }}>
        <div className="vk-mr-rail" ref={rail}>
          <span className="vk-mr-fill" style={{ width: position(shown) }} />
          {levels.map((l, i) => <span className="vk-mr-stop" key={i}
            data-reached={i <= shown || undefined} style={{ left: position(i) }} />)}
          <span className="vk-mr-thumb" style={{ left: position(shown) }} />
        </div>
      </div>
      <div className="vk-mr-labels" style={{ '--ov-levels': levels.length } as React.CSSProperties}>
        {levels.map((l, i) => <button type="button" key={i} className="vk-mr-label"
          data-current={i === shown || undefined} data-default={i === standard || undefined}
          style={{ left: position(i) }} disabled={locked} tabIndex={-1} title={l.name}
          onClick={() => choose(i)}>{l.name}</button>)}
      </div>
    </div>
  </div>
}
