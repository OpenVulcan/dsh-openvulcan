import type { ReactNode, RefObject } from 'react'
import { defaultId, edit, initialLayout, nameLimit, projectKey, resolveLayout, type Action, type Group, type Layout, type Preferences, type Project } from './layout.ts'
import type { GroupText } from './locales.ts'

export interface Source<T> {
  getSnapshot(): T
  subscribe(listener: () => void): () => void
}
interface FormState {
  status: 'loading' | 'ready' | 'unavailable'
  writable: boolean
  value?: Preferences
  base?: Partial<Preferences>
  revision?: number
}
export interface GroupForm extends Source<FormState> {
  mutate(ops: { op: 'set' | 'unset'; path: string[]; value?: boolean | Layout }[], expected?: number): Promise<boolean>
}
type Dialog = { kind: 'create'; projects: string[]; after?: string } | { kind: 'delete' | 'rename'; group: Group }
type State = { dialog?: Dialog; saving: boolean; failed: boolean }
type MenuAction = { id: string; label: string; disabled?: boolean; run?: () => void; children?: MenuAction[] }
export interface ProjectServices {
  workspaces: { list: Source<{ items: readonly Project[] }> }
  contextMenus: {
    register(entry: { id: string; target: 'workspace'; order: number; resolve(props: { workspaceId: string }): MenuAction[] }): () => void
  }
}
export type ViewStore = Source<{ groupBy: string }>
export type GroupProps = { store: GroupStore; t: GroupText }
export interface Picker {
  renderFactorySlot(name: 'workspace.picker', options: {
    open: boolean; anchorRef: RefObject<HTMLElement | null>; onPick(id: string): void; onClose(): void
  }): ReactNode
}

export class GroupStore {
  private state: State = { saving: false, failed: false }
  private subscribers = new Set<() => void>()
  constructor(
    private form: GroupForm,
    private workspaces: ProjectServices['workspaces']['list'],
    readonly defaultName: () => string,
  ) {}

  private update(value: Partial<State>) {
    this.state = { ...this.state, ...value }
    for (const notify of this.subscribers) notify()
  }

  snapshot = () => this.state
  config = () => this.form.getSnapshot()
  projects = () => this.workspaces.getSnapshot().items
  watchConfig = (notify: () => void) => this.form.subscribe(notify)
  watchProjects = (notify: () => void) => this.workspaces.subscribe(notify)
  subscribe = (notify: () => void) => {
    this.subscribers.add(notify)
    return () => { this.subscribers.delete(notify) }
  }

  dialog = (dialog?: Dialog) => { if (!this.state.saving) this.update({ dialog, failed: false }) }
  dismiss = () => this.update({ failed: false })
  show = (grouped: boolean) => this.write('projectGrouping', grouped)
  apply = (action: Action) => {
    const layout = this.config().value?.projectGroupLayout
    const next = layout && edit(layout, this.projects(), action)
    if (!next) {
      this.update({ failed: true })
      return Promise.resolve(false)
    }
    return this.write('projectGroupLayout', next)
  }

  private async write(field: keyof Preferences, value: Layout | boolean) {
    const { status, writable, revision, base } = this.config()
    if (this.state.saving || status !== 'ready' || !writable) return false
    const reset = field === 'projectGrouping' ? value === (base?.projectGrouping ?? false)
      : JSON.stringify(value) === JSON.stringify(base?.projectGroupLayout ?? initialLayout)
    this.update({ saving: true, failed: false })
    let saved = false
    try {
      saved = await this.form.mutate([reset ? { op: 'unset', path: [field] } : { op: 'set', path: [field], value }], revision)
    } catch { /* Keep the current form and the user's draft. 保留原表单和输入值。 */ }
    this.update({ saving: false, failed: !saved })
    return saved
  }

  menu(t: GroupText, id: string): MenuAction[] {
    const { status, value, writable } = this.config()
    if (status !== 'ready' || !value?.projectGrouping || !writable || this.state.saving) return []
    const { groups, pins } = resolveLayout(value.projectGroupLayout, this.projects())
    const key = projectKey(id)
    const pinned = pins.includes(key)
    return [
      { id: 'move', label: t('move'), children: [
        ...groups.map(group => ({
          id: group.id, label: groupName(group, t), disabled: group.projects.includes(id),
          run: () => { void this.apply({ kind: 'move', projects: [id], to: group.id }) },
        })),
        { id: 'create', label: t('create'), run: () => this.dialog({ kind: 'create', projects: [id] }) },
      ] },
      { id: 'pin', label: t(pinned ? 'unpin' : 'pin'), run: () => { void this.apply({ kind: 'pin', key, pinned: !pinned }) } },
    ]
  }
}

export function groupName(group: Group, t: GroupText) {
  return group.id === defaultId ? t('projects') : group.name
}

export function validName(name: string) {
  return name.trim().length > 0 && [...name.trim()].length <= nameLimit
}
