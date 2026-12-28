export const projectSection = 'openvulcan-project-groups'
export const defaultId = 'default'
export const nameLimit = 80
export interface Group { id: string; name: string; projects: string[] }
export interface Layout { groups: Group[]; pins: string[] }
export interface Preferences { projectGrouping: boolean; projectGroupLayout: Layout }
export const initialLayout: Layout = { groups: [{ id: defaultId, name: '', projects: [] }], pins: [] }
export interface Project { workspaceId: string; title: string; path: string; sessionIds: readonly string[] }
export const groupKey = (id: string) => 'group:' + id
export const projectKey = (id: string) => 'project:' + id
export type Item = { kind: 'project' | 'group'; id: string }
export const itemKey = (item: Item) => item.kind + ':' + item.id

// The host list can be partial during reconnect or on restricted peers. Only
// materialize new members during an edit, never prune absent IDs on refresh.
// 重连和受限客户端收到的清单可能不完整。仅在编辑时补入新成员，刷新不清理缺席的 ID。
export function resolveLayout(layout: Layout, items: readonly Project[]): Layout {
  const seen = new Set<string>()
  const ids = new Set<string>()
  const groups: Group[] = []
  for (const group of layout.groups) {
    if (!group.id || ids.has(group.id) || (group.id !== defaultId && !group.name.trim())) continue
    ids.add(group.id)
    groups.push({ ...group, projects: group.projects.filter(id => !seen.has(id) && seen.add(id)) })
  }
  let base = groups.find(g => g.id === defaultId)
  if (!base) groups.push(base = { id: defaultId, projects: [], name: '' })
  for (const { workspaceId } of items) if (!seen.has(workspaceId)) base.projects.push(workspaceId)
  const valid = new Set(groups.flatMap(g => [groupKey(g.id), ...g.projects.map(projectKey)]))
  return { groups, pins: [...new Set(layout.pins)].filter(id => valid.has(id)) }
}

export type Action =
  | { kind: 'create'; id: string; name: string; projects: string[]; after?: string }
  | { kind: 'rename'; id: string; name: string }
  | { kind: 'delete'; id: string }
  | { kind: 'move'; projects: string[]; to: string; before?: string; after?: boolean }
  | { kind: 'pin'; key: string; pinned: boolean }
  | { kind: 'sort'; key: string; target: string; after: boolean }

function moveProjects(layout: Layout, action: Extract<Action, { kind: 'move' }>) {
  const group = layout.groups.find(g => g.id === action.to)
  if (!group) return false
  const ids = new Set(action.projects)
  if (!ids.size || (action.before && ids.has(action.before))) return false
  for (const g of layout.groups) g.projects = g.projects.filter(id => !ids.has(id))
  const at = action.before ? group.projects.indexOf(action.before) : -1
  if (action.before && at === -1) return false
  group.projects.splice(at === -1 ? group.projects.length : at + Number(!!action.after), 0, ...ids)
  return true
}

// Pins only change placement, not membership. The native workspace order and
// the session accounts never receive our sorting operations.
// 置顶只改变展示位置，取消后回到原组。分组排序不写入原生工作区顺序和会话归属。
export function edit(layout: Layout, items: readonly Project[], action: Action): Layout | undefined {
  const next = resolveLayout(layout, items)
  const { groups, pins } = next
  switch (action.kind) {
    case 'create':
    case 'rename': {
      const name = action.name.trim()
      if (!name || [...name].length > nameLimit || !action.id || action.id === defaultId) return
      const existing = groups.find(g => g.id === action.id)
      if (action.kind === 'rename') {
        if (!existing) return
        existing.name = name
      } else {
        if (existing) return
        const position = groups.findIndex(g => g.id === (action.after ?? defaultId))
        if (position < 0) return
        groups.splice(position + Number(!!action.after), 0, { id: action.id, name, projects: [] })
        moveProjects(next, { kind: 'move', to: action.id, projects: action.projects })
      }
      break
    }
    case 'delete': {
      const index = groups.findIndex(g => g.id === action.id)
      if (index < 0 || action.id === defaultId) return
      const [removed] = groups.splice(index, 1)
      groups.find(g => g.id === defaultId)!.projects.push(...removed!.projects)
      next.pins = pins.filter(id => id !== groupKey(action.id))
      break
    }
    case 'move':
      if (!moveProjects(next, action)) return
      break
    case 'pin':
      if (!groups.some(g => groupKey(g.id) === action.key || g.projects.some(id => projectKey(id) === action.key))) return
      next.pins = pins.filter(id => id !== action.key)
      if (action.pinned) next.pins.push(action.key)
      break
    case 'sort': {
      const pinned = pins.includes(action.key)
      if (pinned !== pins.includes(action.target) || action.key === action.target) return
      const reorder = <T,>(rows: T[], key: (value: T) => string) => {
        const from = rows.findIndex(row => key(row) === action.key)
        if (from < 0) return false
        const [moved] = rows.splice(from, 1)
        const to = rows.findIndex(row => key(row) === action.target)
        if (to < 0) return false
        rows.splice(to + Number(action.after), 0, moved!)
        return true
      }
      if (!(pinned ? reorder(pins, id => id) : reorder(groups, g => groupKey(g.id)))) return
      break
    }
  }
  return next
}

export type Row = { kind: 'group'; id: string; group: Group; count: number; sessions: number; pinned: boolean }
  | { kind: 'project'; id: string; group: Group; project: Project; pinned: boolean }

export function rowsOf(layout: Layout, items: readonly Project[]): Row[] {
  const byId = new Map(items.map(item => [item.workspaceId, item]))
  const { groups, pins } = resolveLayout(layout, items)
  const pinned = new Set(pins)
  const blocks = new Map<string, Row[]>()
  for (const group of groups) {
    const members: Row[] = []
    let sessions = 0
    for (const id of group.projects) {
      const project = byId.get(id)
      if (!project) continue
      const key = projectKey(id)
      const row = { kind: 'project', id, project, group, pinned: pinned.has(key) } as const
      if (row.pinned) blocks.set(key, [row])
      else {
        members.push(row)
        sessions += project.sessionIds.length
      }
    }
    const key = groupKey(group.id)
    blocks.set(key, [{ kind: 'group', id: group.id, group, count: members.length, sessions, pinned: pinned.has(key) }, ...members])
  }
  return [...pins, ...groups.map(g => groupKey(g.id)).filter(key => !pinned.has(key))].flatMap(key => blocks.get(key) ?? [])
}

export function dropAction(from: Row, to: Row, after: boolean): Action | undefined {
  if (itemKey(from) === itemKey(to)) return
  if (from.pinned || from.kind === 'group') {
    if (from.pinned !== to.pinned || (!from.pinned && to.kind !== 'group')) return
    return { kind: 'sort', key: itemKey(from), target: itemKey(to), after }
  }
  if (to.kind === 'group') {
    if (from.group.id !== to.id) return { kind: 'move', projects: [from.id], to: to.id }
  } else if (!to.pinned) {
    return { kind: 'move', projects: [from.id], to: to.group.id, before: to.id, after }
  }
}
