import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ChangeTotals } from './contracts.ts'
import type { Text } from './locales.ts'
import { useUpdates } from './updates.ts'
import styles from './review.css'

type Target = { sessionId: string; occurrence?: { commands: { refresh?: () => void } } }
export type Sidebar = {
  focusedTarget: (node: Element) => Target | undefined
  isTargetCurrent: (target: Target) => boolean
}

// DSH uses JSON.stringify(state.local) as part of the patch read key. Render
// only the totals in the native row, without publishing a new panel snapshot.
// DSH 把 state.local 纳入差异读取键。只在环境行展示汇总，不更新宿主审查快照。
export function EnvironmentTotals({ id, active, t }: { id: string; active: boolean; t: Text }) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [body, setBody] = useState<Element | null>(null)
  const [totals, setTotals] = useState<ChangeTotals>()
  useLayoutEffect(() => {
    const section = anchor.current?.closest('[data-slot-item]')?.parentElement
    if (!section) return
    const find = () => setBody(section.querySelector('[data-forge-local] > button[data-row-part="body"]'))
    find()
    const observer = new MutationObserver(find)
    observer.observe(section, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])
  useUpdates(id, 0, active && !!body, undefined, (next) => setTotals(next.totals), 'summary')
  const label = body?.querySelector('[data-row-part="content"]')
  return (
    <>
      <span hidden ref={anchor} />
      <style>{styles}</style>
      {body && totals && (
        <>
          {label &&
            totals.count > 0 &&
            createPortal(
              <span className="ovg-files">
                {' · '}
                {totals.count === 1 ? t('fileOne') : t('fileCount').replace('{count}', String(totals.count))}
              </span>,
              label,
            )}
          {createPortal(
            <span className="ovg-counts" title={totals.base}>
              <span>+{totals.additions}</span>
              <span>−{totals.deletions}</span>
            </span>,
            body,
          )}
          {totals.limited && <small className="ovg-limited">{t('limited')}</small>}
        </>
      )}
    </>
  )
}

type ReviewProps = {
  sidebar: Sidebar
  target: { sessionId: string; source: { kind: string } }
  form: 'bar' | 'menu'
  t: Text
}

export function ReviewNotice({ target, sidebar, form, t }: ReviewProps) {
  if (form !== 'bar' || target.source.kind !== 'local') return null
  return <LocalReview key={target.sessionId} id={target.sessionId} sidebar={sidebar} t={t} />
}

function LocalReview({ id, sidebar, t }: { id: string; sidebar: Sidebar; t: Text }) {
  const marker = useRef<HTMLSpanElement>(null)
  const [root, setRoot] = useState<HTMLElement | null>(null)
  const [pending, setPending] = useState(false)
  useLayoutEffect(() => {
    const view = marker.current?.closest<HTMLElement>('[data-forge-changes="local"]')
    const toolbar = marker.current?.closest('[data-tree]')
    if (!view || !toolbar) return
    // DSH mounts the scope control only for a visible local tab. Its own
    // refresh command (button, shortcut or a write) turns the refresh glyph.
    // 仅可见的本地标签有范围控件。原生刷新、快捷键和写入重读均会触发刷新图标。
    let scope: string | null = null
    let turning = false
    const sync = () => {
      const current = toolbar.querySelector('[data-forge-scope]')?.getAttribute('data-forge-scope') ?? null
      setRoot(current === null ? null : view)
      if (current === null) return
      const busy = !!toolbar.querySelector('[data-turning]')
      if (scope !== current || (busy && !turning)) setPending(false)
      turning = busy
      scope = current
    }
    // Refresh can be clicked again while the previous glyph is still spinning.
    // 前一次动画未结束时再次点击，图标不会重新出现一次。
    const repeat = (event: Event) => {
      const button = toolbar.querySelector('[data-turning]')?.closest('button')
      if (event.target instanceof Node && button?.contains(event.target)) setPending(false)
    }
    toolbar.addEventListener('click', repeat, true)
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(toolbar, { childList: true, subtree: true, attributeFilter: ['data-forge-scope', 'data-turning'] })
    return () => {
      observer.disconnect()
      toolbar.removeEventListener('click', repeat, true)
    }
  }, [])
  useUpdates(id, 0, !!root, undefined, () => setPending(true), 'review')
  function refresh() {
    const tab = root && sidebar.focusedTarget(root)
    if (!tab || tab.sessionId !== id || !sidebar.isTargetCurrent(tab)) return
    const run = tab.occurrence?.commands.refresh
    if (!run) return
    setPending(false)
    run()
  }
  // The toolbar's plugin slot folds into More as the file controls load.
  // Keep the notice outside that measuring row, and leave the diff mounted.
  // 原生工具栏会随宽度折叠扩展项。提示固定在审查区底部，不参与测宽或替换差异。
  return (
    <>
      <span hidden ref={marker} />
      {root &&
        pending &&
        createPortal(
          <div className="ovg-review-notice" role="status">
            <style>{styles}</style>
            <span>{t('pendingReview')}</span>
            <button type="button" onClick={refresh}>
              {t('refresh')}
            </button>
          </div>,
          root,
        )}
    </>
  )
}
