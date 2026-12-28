import { useRef, type ReactNode, type Ref } from 'react'
import { useSlidingTabIndicator, useTabStripOverflow } from './tabstrip.ts'
import styles from './tabs.css'

export function SettingsTabs({ label, toolbar, children, actions }: {
  label: string; toolbar?: Ref<HTMLElement>; children: ReactNode; actions?: ReactNode
}) {
  const strip = useRef<HTMLDivElement>(null)
  const ink = useRef<HTMLSpanElement>(null)
  useTabStripOverflow(strip, true)
  useSlidingTabIndicator(strip, ink, true)
  return <header className="ov-toolbar vk-page-tabs" ref={toolbar}>
    <style>{styles}</style>
    <div className="vk-tabstrip" ref={strip}>
      <nav className="vk-dir-list" aria-label={label}>{children}</nav>
      <span aria-hidden="true" className="vk-tabstrip-ink" ref={ink} />
    </div>
    {actions}
  </header>
}
