import { useLayoutEffect, useRef } from 'react'
import { dropAction, itemKey, type Row } from './layout.ts'
import type { GroupStore } from './store.ts'

export const workspaceTitle = '[role="treeitem"][data-row-key^="workspace:"]'
export const sortKeys = 'Alt+ArrowUp Alt+ArrowDown'
const sourceSelector = '.ov-pg-toggle, [data-pg-kind], ' + workspaceTitle

export function useRowSorting(list: HTMLElement | null | undefined, rows: Row[], store: GroupStore, writable: boolean) {
  // Session events can refresh the workspace list during a drag.
  // 会话事件会刷新工作区列表，拖动期间按稳定 ID 读取最新归属。
  const live = useRef(new Map<string, Row>())
  useLayoutEffect(() => { live.current = new Map(rows.map(row => [itemKey(row), row])) }, [rows])

  useLayoutEffect(() => {
    if (!list) return
    let source: string | undefined
    let marker: HTMLElement | undefined
    let fromControl = false
    const clear = () => {
      if (marker) delete marker.dataset.pgEdge
      marker = undefined
    }
    const finish = () => {
      source = undefined
      clear()
      document.removeEventListener('dragover', hover, true)
      document.removeEventListener('drop', hover, true)
      document.removeEventListener('dragend', finish, true)
      window.removeEventListener('blur', finish)
    }
    const hover = (event: DragEvent) => {
      clear()
      const target = event.target instanceof Element && event.target.closest<HTMLElement>('[data-pg-key]')
      if (!target || !list.contains(target) || !source) return
      const from = live.current.get(source)
      const other = live.current.get(target.dataset.pgKey!)
      if (!from || !other) return
      const rect = (target.querySelector(workspaceTitle) ?? target).getBoundingClientRect()
      const after = event.clientY >= rect.top + rect.height / 2
      const action = dropAction(from, other, after)
      if (!action) return
      event.preventDefault()
      event.stopPropagation()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      if (event.type === 'drop') { finish(); void store.apply(action); return }
      marker = target
      target.dataset.pgEdge = action.kind === 'move' && other.kind === 'group' ? 'inside' : after ? 'bottom' : 'top'
    }
    // A drag from a child control reports its draggable ancestor as the source.
    // 浏览器把可拖动的父行当作拖动源，需先记住按下时是否点中了行内控件。
    const press = (event: PointerEvent) => {
      fromControl = event.target instanceof Element &&
        !!event.target.closest('button:not(.ov-pg-toggle), input, select, a, textarea, [contenteditable=true]')
    }
    const sourceKey = (target: EventTarget | null) => target instanceof HTMLElement && target.matches(sourceSelector)
      ? target.closest<HTMLElement>('[data-pg-key]')?.dataset.pgKey : undefined
    const start = (event: DragEvent) => {
      const id = sourceKey(event.target)
      if (!id) return
      // Capture only managed workspace titles. DSH keeps session drags and its own workspace order.
      // 只接管已分组的工作区标题，保留 DSH 的会话拖放和原生工作区顺序。
      event.stopPropagation()
      if (fromControl || !writable || !live.current.has(id) || !event.dataTransfer) {
        event.preventDefault()
        return
      }
      source = id
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('application/x-openvulcan-project', id)
      document.addEventListener('dragover', hover, true)
      document.addEventListener('drop', hover, true)
      document.addEventListener('dragend', finish, true)
      window.addEventListener('blur', finish)
    }
    const keydown = (event: KeyboardEvent) => {
      if (!writable || !event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
      const id = sourceKey(event.target)
      const row = id && live.current.get(id)
      if (!row) return
      event.preventDefault()
      event.stopPropagation()
      const down = event.key === 'ArrowDown'
      const peers = Array.from(live.current.values()).filter(r => row.pinned ? r.pinned : !r.pinned && row.kind === r.kind)
      const next = peers[peers.indexOf(row) + (down ? 1 : -1)]
      const action = next && dropAction(row, next, down)
      if (action) void store.apply(action)
    }
    list.addEventListener('pointerdown', press, true)
    list.addEventListener('dragstart', start, true)
    list.addEventListener('keydown', keydown, true)
    return () => {
      finish()
      list.removeEventListener('pointerdown', press, true)
      list.removeEventListener('dragstart', start, true)
      list.removeEventListener('keydown', keydown, true)
    }
  }, [list, store, writable])
}
