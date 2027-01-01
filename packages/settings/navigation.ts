import type { ComponentType } from 'react'
import type { Translate } from '../model-manager/locales.ts'
import { SettingsPage } from './page.tsx'

export const settingsPanelId = 'openvulcan-settings'
const actionSlot = 'openvulcan.settings.actions'
export const environmentSlot = 'openvulcan.settings.environment'
export const skillsSlot = 'openvulcan.settings.skills'
export const projectGroupsSlot = 'openvulcan.settings.project-groups'
export const usageSlot = 'openvulcan.settings.usage'
export const notificationsSlot = 'openvulcan.settings.notifications'
export const detectionSlot = 'openvulcan.settings.detection'
export const optimizationSlot = 'openvulcan.settings.optimization'
export const archiveSlot = 'openvulcan.settings.archive'
export const memorySlot = 'openvulcan.settings.memory'
export const collaborationSlot = 'openvulcan.settings.collaboration'
const extras = [detectionSlot, memorySlot, collaborationSlot, environmentSlot, skillsSlot, projectGroupsSlot, usageSlot, optimizationSlot, archiveSlot, notificationsSlot] as const
export const modelsSlot = 'openvulcan.settings.models'
type Dispose = () => void
interface Observable<T> {
  getSnapshot(): T
  subscribe(listener: () => void): Dispose
}
interface Shell extends Observable<{ open: boolean; activeId?: string }> {
  actions: { close(): void }
}
interface Section {
  options: { id: string; label?: string | (() => string); order?: number }
}
interface Action extends Section {
  component: ComponentType
  locale?: string
  inject?: () => object
}

export interface SettingsContext {
  layout: {
    panelInfo: Observable<{ activePanelId: string | null }>
    selectPanel(panel: string | null): void
  }
  locale: Observable<{ revision: number }>
  slots: {
    inject(name: string, setup: () => Dispose): Dispose
    register<P>(options: { name: string; key?: string; id?: string; order?: number; locale?: string
      children?: Record<string, { kind: 'list'; scope: 'root' }>; inject?: () => object },
    component: ComponentType<P>): Dispose
    entriesOfSlot(name: 'sidebar.settings'): readonly { store?: { create(): Shell } }[]
    entriesOfSlot(name: 'settings.section' | typeof modelsSlot | typeof extras[number]): readonly Section[]
    entriesOfSlot(name: 'settings.action'): readonly Action[]
    getVersion(name: string): number
    subscribe(name: string, listener: () => void): Dispose
  }
}

// The host owns settings.action. Reuse its document controller and locale in
// our own outlet without bypassing the renderer's child-slot ownership.
// 宿主的操作插槽属于原设置入口。通过新插槽复用配置文件控制器和语言环境。
function mountActions({ slots }: SettingsContext) {
  let current: Action | undefined
  let detach: Dispose | undefined
  const sync = () => {
    const action = slots.entriesOfSlot('settings.action').find(a => a.options.id === 'open-document')
    if (current === action) return
    detach?.()
    current = action
    detach = action && slots.register({
      name: actionSlot, id: action.options.id, locale: action.locale, inject: action.inject,
    }, action.component)
  }
  const unsubscribe = slots.subscribe('settings.action', sync)
  sync()
  return () => { unsubscribe(); detach?.() }
}

export function settingsNavigation(ctx: SettingsContext) {
  const { layout, slots, locale } = ctx
  let selected: string | undefined
  const listeners = new Set<() => void>()
  const select = (id?: string) => {
    selected = id
    for (const notify of listeners) notify()
  }
  const visible = () => layout.panelInfo.getSnapshot().activePanelId === settingsPanelId
  const back = () => { if (visible()) layout.selectPanel(null) }
  // A settings.section contribution is also treated as a plugin detail page by DSH.
  // 设置页私有插槽只在模型子插件运行时替换原生模型区，不会被主控详情重复挂载。
  const item = ({ options: { id, label, order } }: Section, slot?: string) => ({
    id, label: (typeof label === 'function' ? label() : label) ?? id, order: order ?? 0, slot,
  })
  const sections = () => {
    const models = slots.entriesOfSlot(modelsSlot)[0]
    const rows = slots.entriesOfSlot('settings.section').map(section =>
      section.options.id === 'models' && models ? item(models, modelsSlot) : item(section))
    for (const slot of extras) {
      for (const section of slots.entriesOfSlot(slot)) rows.push(item(section, slot))
    }
    return rows.sort((a, b) => a.order - b.order)
  }
  return {
    back, sections, select,
    subscribe(notify: () => void) {
      listeners.add(notify)
      const registry = slots.subscribe('settings.section', notify)
      const features = slots.subscribe(modelsSlot, notify)
      const additional = extras.map(slot => slots.subscribe(slot, notify))
      const translation = locale.subscribe(notify)
      return () => { listeners.delete(notify); registry(); features(); additional.forEach(dispose => dispose()); translation() }
    },
    snapshot: () => [slots.getVersion('settings.section'), slots.getVersion(modelsSlot), ...extras.map(slot => slots.getVersion(slot)), locale.getSnapshot().revision, selected].join(':'),
    current: () => selected,
    connect() {
      // RC1 shares one store between its launcher, preferences shortcut and
      // settingsNavigation. Consume an open intent before the portal renders.
      // 同步接收宿主各入口的打开信号，不挂载遮罩，不改变会话或布局偏好。
      const shell = slots.entriesOfSlot('sidebar.settings')[0]?.store?.create()
      if (!shell) return () => {}
      const open = () => {
        const { open, activeId } = shell.getSnapshot()
        if (!open) return
        if (visible() && !activeId) back()
        else {
          select(activeId ?? sections()[0]?.id)
          if (!visible()) layout.selectPanel(settingsPanelId)
        }
        shell.actions.close()
      }
      const unsubscribe = shell.subscribe(open)
      open()
      return () => { unsubscribe(); back() }
    },
  }
}

export function installSettings(ctx: SettingsContext, t: Translate) {
  const { slots } = ctx
  const navigation = settingsNavigation(ctx)
  slots.inject('main', () => {
    const page = slots.register({
      name: 'main', key: settingsPanelId,
      children: { [actionSlot]: { kind: 'list', scope: 'root' }, [modelsSlot]: { kind: 'list', scope: 'root' },
        [environmentSlot]: { kind: 'list', scope: 'root' }, [skillsSlot]: { kind: 'list', scope: 'root' },
        [projectGroupsSlot]: { kind: 'list', scope: 'root' }, [usageSlot]: { kind: 'list', scope: 'root' },
        [detectionSlot]: { kind: 'list', scope: 'root' }, [optimizationSlot]: { kind: 'list', scope: 'root' },
        [memorySlot]: { kind: 'list', scope: 'root' },
        [collaborationSlot]: { kind: 'list', scope: 'root' },
        [archiveSlot]: { kind: 'list', scope: 'root' }, [notificationsSlot]: { kind: 'list', scope: 'root' } },
      inject: () => ({ t, navigation, actionSlot }),
    }, SettingsPage)
    const actions = slots.inject(actionSlot, () => mountActions(ctx))
    const shell = slots.inject('settings.header', navigation.connect)
    return () => { shell(); actions(); page() }
  })
  return navigation
}
