import { useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { Glyph, GroupActions, ProjectDialogs } from './controls.tsx'
import { sortKeys, useRowSorting, workspaceTitle } from './drag.ts'
import { itemKey, rowsOf, type Row } from './layout.ts'
import { groupName, type GroupProps, type Picker, type ViewStore } from './store.ts'
import { useGroups, useProjects } from './use-groups.ts'

const areaSelector = '[data-slot="sidebar.workspaces"] [data-sidebar-list-area]'
const foldedKey = 'openvulcan.project-groups.collapsed.v1'
type Browser = { tree: HTMLElement; sections: Map<string, HTMLElement> }

// RC1 has a single browser slot and no group header seat. Project only into
// the rendered workspace tree, never move or recreate a native React row.
// RC1 只开放整个浏览器插槽。仅在工作区树中挂载组头，不移动或重建宿主行。
function inspect(area: Element | null): Browser | undefined {
  const tree = area?.querySelector<HTMLElement>('[role="tree"]')
  if (!tree) return
  const sections = new Map<string, HTMLElement>()
  const headers = tree.querySelectorAll<HTMLElement>(workspaceTitle)
  for (const header of Array.from(headers)) {
    // A hover card can wrap the project header. Sort the direct child of the tree.
    // 工作区标题可能带悬浮卡片，排序对象始终取树的直接子节点。
    let section = header.parentElement
    while (section && section.parentElement !== tree) section = section.parentElement
    const key = header.dataset.rowKey!.slice('workspace:'.length)
    if (!section || section === tree || sections.has(key)) return
    sections.set(key, section)
  }
  if (sections.size) return { tree, sections }
}

function useBrowser() {
  const [browser, set] = useState<Browser>()
  useLayoutEffect(() => {
    let area: Element | null
    let current: Browser | undefined
    const sync = () => {
      if (!area?.isConnected) area = document.querySelector(areaSelector)
      const next = inspect(area)
      if (current?.tree === next?.tree && current?.sections.size === next?.sections.size &&
        (!next || Array.from(next.sections).every(([key, el]) => current?.sections.get(key) === el))) return
      current = next
      set(next)
    }
    sync()
    const observer = new MutationObserver(records => {
      if (!area?.isConnected || records.some(r => area?.contains(r.target) &&
        (!current || r.target === current.tree || !current.tree.isConnected))) sync()
    })
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [])
  return browser
}

function applyLayout(browser: Browser, rows: Row[], folded: Set<string>, writable: boolean) {
  const { tree, sections } = browser
  const focusable: HTMLElement[] = []
  tree.dataset.ovPgList = 'sidebar'
  for (const [index, row] of rows.entries()) {
    if (row.kind !== 'project') continue
    const section = sections.get(row.id)
    if (!section) continue
    section.dataset.pgKey = itemKey(row)
    section.style.setProperty('--ov-project-order', String(index))
    section.toggleAttribute('data-pg-folded', !row.pinned && folded.has(row.group.id))
    section.toggleAttribute('data-pg-pinned', row.pinned)
    const header = section.querySelector<HTMLElement>(workspaceTitle)
    if (writable && header?.draggable && !header.hasAttribute('tabindex') && !header.hasAttribute('aria-keyshortcuts')) {
      header.tabIndex = 0
      header.setAttribute('aria-keyshortcuts', sortKeys)
      focusable.push(header)
    }
  }
  return () => {
    for (const header of focusable) {
      header.removeAttribute('tabindex')
      header.removeAttribute('aria-keyshortcuts')
    }
    delete tree.dataset.ovPgList
    for (const section of sections.values()) {
      delete section.dataset.pgKey
      section.style.removeProperty('--ov-project-order')
      section.removeAttribute('data-pg-folded')
      section.removeAttribute('data-pg-pinned')
    }
  }
}

function readFolded(): Set<string> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(foldedKey) ?? '[]')
    if (Array.isArray(value)) return new Set(value.filter(id => typeof id === 'string'))
  } catch { /* Local preference may be unavailable. 本地存储可能不可用。 */ }
  return new Set()
}

function Sidebar({ store, t, renderFactorySlot }: GroupProps & Picker) {
  const { value, writable } = useGroups(store)
  const projects = useProjects(store)
  const browser = useBrowser()
  const [folded, setFolded] = useState(readFolded)
  const rows = useMemo(() => !browser || !value ? [] : rowsOf(value.projectGroupLayout,
    projects.filter(project => browser.sections.has(project.workspaceId))), [browser, projects, value])
  useLayoutEffect(() => browser && applyLayout(browser, rows, folded, writable), [browser, rows, folded, writable])
  useRowSorting(browser?.tree, rows, store, writable)
  useEffect(() => {
    try { localStorage.setItem(foldedKey, JSON.stringify([...folded])) } catch { /* optional */ }
  }, [folded])
  if (!browser) return null
  const toggle = (id: string) => setFolded(old => {
    const next = new Set(old)
    if (!next.delete(id)) next.add(id)
    return next
  })
  return <>{rows.map((row, index) => {
    const key = itemKey(row)
    if (row.kind === 'project') return null
    const title = groupName(row.group, t)
    const expanded = !folded.has(row.id)
    return createPortal(<div className="ov-pg-heading" style={{ order: index }} data-pg-key={key} role="treeitem"
      aria-expanded={expanded}>
      <button className="ov-pg-toggle" type="button" aria-expanded={expanded}
        draggable={writable} aria-keyshortcuts={writable ? sortKeys : undefined}
        aria-description={writable ? t('sort') : undefined}
        title={title + ' · ' + row.count + ' ' + t('projects') + ' · ' + row.sessions + ' ' + t('sessions')}
        onClick={() => toggle(row.id)}>
        <Glyph icon="caret" />{row.pinned && <Glyph icon="pin" />}
        <span>{title}</span><small>{row.count}</small>
      </button>
      {writable && <GroupActions {...{ row, store, t, renderFactorySlot }} />}
    </div>, browser.tree, key)
  })}</>
}

interface SidebarProps extends GroupProps, Picker {
  view(): ViewStore | undefined
  watchView(listener: () => void): () => void
}

export function SidebarLayer(props: SidebarProps) {
  const { store, t, view, watchView } = props
  const { value } = useGroups(store)
  const mode = useSyncExternalStore(watchView, () => view()?.getSnapshot().groupBy)
  return <>
    <ProjectDialogs store={store} t={t} />
    {value?.projectGrouping && mode === 'workspace' && <Sidebar {...props} />}
  </>
}
