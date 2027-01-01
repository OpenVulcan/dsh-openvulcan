import { useLayoutEffect, type ComponentType } from 'react'
import { section } from '../../core/catalog.ts'
import type { ModelRemote, SettingsSchema } from '../../harness/providers.ts'
import { languages, type en, type Translate } from '../../model-manager/locales.ts'
import { detectionSlot } from '../../settings/navigation.ts'
import { DetectionPage } from '../../detection/page.tsx'
import { DetectionLink } from '../../detection/client.ts'
import { detectionDirectory } from '../../detection/directory.ts'
import { accounts } from '../../model-manager/accounts.tsx'
import type { PickerCatalog } from '../../model-manager/selector.ts'
import { detectionId } from '../../detection/contracts.ts'
import { detectionLocales, type DetectionText } from '../../detection/locales.ts'
import detectionLogo from '../icons/detection.png'
import { ModelPage } from '../../model-manager/page.tsx'
import { installPicker } from '../../model-manager/account-picker.tsx'
import { ModelWorkspace } from '../../model-manager/navigation.ts'
import { EnvironmentPage, RequestPanel, type Owner } from '../../environment/page.tsx'
import { envLocales, type EnvText } from '../../environment/locales.ts'
import { SkillsPage } from '../../skills/page.tsx'
import { skillLocales, type SkillText } from '../../skills/locales.ts'
import { UsagePage } from '../../usage/page.tsx'
import { OptimizationPage, type OptimizationProps } from '../../optimization/page.tsx'
import { optimizationLocales, type OptimizationText } from '../../optimization/locales.ts'
import { optimizationSlot } from '../../settings/navigation.ts'
import { mountGit, type GitClient } from '../../git/page.tsx'
import gitLogo from '../icons/git.png'
import optimizationLogo from '../icons/optimization.png'
import { ArchivePage, type ArchiveHost, type ArchiveProps } from '../../archive/page.tsx'
import { archiveLocales, type ArchiveText } from '../../archive/locales.ts'
import { archiveSlot } from '../../settings/navigation.ts'
import archiveLogo from '../icons/archive.png'
import { usageLocales, type UsageText } from '../../usage/locales.ts'
import usageLogo from '../icons/usage.png'
import noticeLogo from '../icons/notifications.png'
import { notifications, type NoticeHost } from '../../notifications/client.ts'
import { noticeLocales, type NoticeText } from '../../notifications/locales.ts'
import { NotificationsPage, type NoticeProps } from '../../notifications/page.tsx'
import { installAssistant, installMemory } from '../../collaboration/assistant/client.js'
import { CollaborationPage, DueNotice, Workflows } from '../../collaboration/page.tsx'
import { collaborationSlot, memorySlot } from '../../settings/navigation.ts'
import { collabLocales, type CollabText } from '../../collaboration/locales.ts'
import memoryLogo from '../icons/memory.svg'
import collaborationLogo from '../icons/collaboration.svg'
import { CollaborationIcon, EnvironmentIcon, SkillsIcon, UsageIcon } from '../../settings/page.tsx'
import { installFeedback } from '../../settings/feedback.ts'
import environmentLogo from '../icons/environment.png'
import skillsLogo from '../icons/skills.png'
import groupsLogo from '../icons/project-groups.png'
import { environmentSlot, installSettings, modelsSlot, notificationsSlot, projectGroupsSlot, skillsSlot, usageSlot, type SettingsContext } from '../../settings/navigation.ts'
import { projectSection } from '../../project-groups/layout.ts'
import { groupLocales, type GroupText } from '../../project-groups/locales.ts'
import { GroupStore, type GroupForm, type GroupProps, type Picker, type ProjectServices, type ViewStore } from '../../project-groups/store.ts'
import { GroupsPage } from '../../project-groups/page.tsx'
import { SidebarLayer } from '../../project-groups/sidebar.tsx'
import groupStyles from '../../project-groups/groups.css'
import { installAppearance, type AppearanceContext } from '../../theme/appearance.tsx'
import { WorkspaceStatus } from '../../theme/workspace-bar.tsx'
import { watchUpdates, type WatchUpdates, type UpdateContext } from './updates.ts'
import statusStyles from './status.css'

type Navigation = ConstructorParameters<typeof ModelWorkspace>[0]
interface Client extends Navigation {
  inject(names: ['slots', 'locale', 'sessions'], setup: (scope: Client & ArchiveHost & Pick<OptimizationProps,'sessions'>) => void): Feature
  inject(names: ['slots', 'locale', 'sessions', 'uiWorkspace', 'layout', 'remote'] | ['slots', 'locale', 'sessions', 'uiWorkspace', 'layout', 'remote', 'connection', 'modelDirectories'], setup: (scope: Client & NoticeHost) => void): Feature
  inject(names: ['pluginNavigation', 'remoteAccess'], setup: (scope: UpdateContext) => void): Feature
  inject(names: ['slots', 'locale', 'workspaces', 'contextMenus'], setup: (scope: Client & ProjectServices) => void): Feature
  inject(names: ['slots', 'settingsNavigation'], setup: (scope: Pick<Client, 'slots'> & { settingsNavigation: NonNullable<ReturnType<Navigation['get']>> }) => void): Feature
  configForms: {
    get(id: typeof section): GroupForm
    whileServed(names: string[], mount: () => () => void): () => void
  }
  inject(names: ['theme', 'configForms'], setup: (scope: AppearanceContext) => void): Feature
  inject(names: ['slots', 'modelDirectories', 'configForms'], setup: (scope: Parameters<typeof installPicker>[0]) => void): void
  inject(names: string[], setup: (scope: Client) => void): Feature
  remote: ModelRemote
  modelDirectories: { catalogState: PickerCatalog; readCatalog(): Promise<unknown> }
  settingsSchema: SettingsSchema
  effect(setup: () => () => void, label: string): void
  locale: {
    register(namespace: typeof detectionId, locales: typeof detectionLocales): () => void
    bind(namespace: typeof detectionId): DetectionText
    register(namespace: 'openvulcan-optimization', locales: typeof optimizationLocales): () => void
    bind(namespace: 'openvulcan-optimization'): OptimizationText
    register(namespace: 'openvulcan-collaboration', locales: typeof collabLocales): () => void
    bind(namespace: 'openvulcan-collaboration'): CollabText
    register(namespace: 'openvulcan-archive', locales: typeof archiveLocales): () => void
    bind(namespace: 'openvulcan-archive'): ArchiveText
    register(namespace: 'openvulcan-notifications', locales: typeof noticeLocales): () => void
    bind(namespace: 'openvulcan-notifications'): NoticeText
    register(namespace: 'openvulcan-usage', locales: typeof usageLocales): () => void
    bind(namespace: 'openvulcan-usage'): UsageText
    register(namespace: typeof projectSection, locales: typeof groupLocales): () => void
    bind(namespace: typeof projectSection): GroupText
    bind(namespace: 'conversation'): (key: 'workspace.defaultName') => string
    register(namespace: 'openvulcan-skills', locales: typeof skillLocales): () => void
    bind(namespace: 'openvulcan-skills'): SkillText
    register(namespace: 'openvulcan-environment', locales: typeof envLocales): () => void
    bind(namespace: 'openvulcan-environment'): EnvText
    register(namespace: string, locales: Record<string, typeof en>): () => void
    bind(namespace: 'settings.webSearch'): import('../../model-manager/web-providers.tsx').WebText
    bind(namespace: 'settings.account'): (key: 'contactUs') => string
    bind(namespace: string): Translate
  }
  slots: {
    register(slot: { name: 'shell.bottom'; priority: number; inject(): Omit<Parameters<typeof WorkspaceStatus>[0], 'useTheme'> },
      component: typeof WorkspaceStatus): () => void
    entriesOfSlot(name: 'sidebar.workspaces'): readonly { store?: { create(): ViewStore } }[]
    subscribe(name: 'sidebar.workspaces', notify: () => void): () => void
    inject(name: string, setup: () => () => void): void
    register<T, Owner = unknown>(slot: {
      name: string; id: string; order: number; priority?: number; label?: () => string; locale?: string; inject(): T
    } | { name: 'main'; key: string; inject(): T }, component: ComponentType<T & Owner>): () => void
  }
}

interface Feature { dispose(): void }
export const inject = ['slots', 'locale', 'configForms', 'layout']

// DSH sidebar entries select a keyed main panel. Forward to the existing
// settings section before paint so both launchers share one editor.
// 侧栏只接受主面板键，在绘制前转交给现有设置页，两个入口共用同一个编辑器。
function SettingsShortcut({ open }: { open(): void }) {
  useLayoutEffect(open, [open])
  return null
}

function shortcut(scope: Client, id: string, order: number, label: () => string, icon: ComponentType<{ size: number }>) {
  scope.inject(['slots', 'settingsNavigation'], ({ slots, settingsNavigation }) => {
    const open = () => settingsNavigation.open({ section: id })
    slots.inject('main', () => slots.register({ name: 'main', key: id, inject: () => ({ open }) }, SettingsShortcut))
    slots.inject('sidebar.panellist', () => slots.register<{}, { size: number }>({
      name: 'sidebar.panellist', id, locale: id, order, label, inject: () => ({}),
    }, icon))
  })
}

export function apply(ctx: Client & SettingsContext) {
  let alerts: ReturnType<typeof notifications> | undefined
  ctx.effect(() => ctx.locale.register(section, languages), 'OpenVulcan locales')
  // A running DSH host can keep the previous package's icon exports after an upgrade.
  // 热更新后宿主可能仍按旧路径返回主包图标。只修正本包组件行，不影响导航或其他插件。
  ctx.effect(() => {
    const sheet = document.createElement('style')
    sheet.textContent = statusStyles + '\n' + [
      [detectionId, detectionLogo],
      ['openvulcan-environment', environmentLogo],
      ['openvulcan-skills', skillsLogo],
      [projectSection, groupsLogo],
      ['openvulcan-usage', usageLogo],
      ['openvulcan-git', gitLogo],
      ['openvulcan-optimization', optimizationLogo],
      ['openvulcan-archive', archiveLogo],
      ['openvulcan-memory', memoryLogo.replaceAll('"', '%22')],
      ['openvulcan-collaboration', collaborationLogo.replaceAll('"', '%22')],
      ['openvulcan-notifications', noticeLogo],
    ].map(([id, logo]) => `[data-plugin-row$=":${id}"] span[aria-hidden="true"] > img[alt=""] { content: url("${logo}"); }`).join('\n')
    document.head.appendChild(sheet)
    return () => sheet.remove()
  }, 'OpenVulcan component artwork and update indicator')
  const t = ctx.locale.bind(section)
  const watch: WatchUpdates = notify => {
    const instance = ctx.inject(['pluginNavigation', 'remoteAccess'], scope => watchUpdates(scope, notify))
    return () => { void instance.dispose() }
  }
  // shell.bottom has one occupant. A host contribution with default priority wins.
  // 底栏是单占位插槽，优先使用宿主已有的实现。
  ctx.slots.inject('shell.bottom', () => ctx.slots.register({
    name: 'shell.bottom', priority: 100, inject: () => ({ watch, t, locale: ctx.locale }),
  }, WorkspaceStatus))
  const account = ctx.locale.bind('settings.account')
  ctx.effect(() => installFeedback(() => account('contactUs')), 'OpenVulcan feedback links')
  // DSH loads one client per package. Each subplugin has its own Cordis
  // lifetime, tied to its host registration rather than a second UI switch.
  // 一个包只加载一次客户端。各子插件跟随各自宿主注册项独立挂载和释放。
  const feature = (id: string, start: () => Feature) => ctx.effect(() =>
    ctx.configForms.whileServed([id], () => {
      const instance = start()
      return () => { void instance.dispose() }
    }), id)
  const detection = new DetectionLink()
  feature(detectionId, () => ctx.inject(['slots', 'locale', 'remote', 'modelDirectories', 'remote.models', 'remote.settings', 'remote.llm', 'remote.credentials'], scope => {
    scope.effect(() => scope.locale.register(detectionId, detectionLocales), 'OpenVulcan model detection locales')
    const text = scope.locale.bind(detectionId)
    const directory = detectionDirectory(scope.remote, () => accounts({ action: 'status', routesOnly: true }),
      () => scope.modelDirectories.catalogState.getSnapshot().value)
    scope.effect(directory.attach, 'OpenVulcan detection directory')
    scope.effect(() => {
      detection.set(text)
      return () => detection.set()
    }, 'OpenVulcan model detection actions')
    scope.slots.inject(detectionSlot, () => scope.slots.register<Parameters<typeof DetectionPage>[0]>({
      name: detectionSlot, id: detectionId, order: 10.5, label: () => text('title'),
      inject: () => ({ t: text, directory }),
    }, DetectionPage))
  }))
  feature('openvulcan-environment', () => ctx.inject(['slots', 'locale'], scope => {
    const id = 'openvulcan-environment'
    scope.effect(() => scope.locale.register(id, envLocales), 'OpenVulcan environment locales')
    const text = scope.locale.bind(id)
    shortcut(scope, id, 30, () => text('title'), EnvironmentIcon)
    scope.slots.inject(environmentSlot, () => scope.slots.register<{ t: EnvText }, Owner>({
      name: environmentSlot, id, order: 11, label: () => text('title'), inject: () => ({ t: text }),
    }, EnvironmentPage))
    scope.slots.inject('shell.overlay', () => scope.slots.register<{ t: EnvText }, Owner>({
      name: 'shell.overlay', id, order: 12, inject: () => ({ t: text }),
    }, RequestPanel))
  }))
  feature('openvulcan-skills', () => ctx.inject(['slots', 'locale'], scope => {
    const id = 'openvulcan-skills'
    scope.effect(() => scope.locale.register(id, skillLocales), 'VulcanSkills locales')
    const text = scope.locale.bind(id)
    shortcut(scope, id, 31, () => text('title'), SkillsIcon)
    scope.slots.inject(skillsSlot, () => scope.slots.register({
      name: skillsSlot, id, order: 12, label: () => text('title'), inject: () => ({ t: text }),
    }, SkillsPage))
  }))
  const pickerListeners = new Set<() => void>()
  let extras: import('../../model-manager/account-picker.tsx').PickerExtras | undefined
  const picker = {
    get: () => extras,
    subscribe(fn: () => void) { pickerListeners.add(fn); return () => { pickerListeners.delete(fn) } },
    share(value: NonNullable<typeof extras>) {
      extras = value
      for (const fn of pickerListeners) fn()
      return () => {
        if (extras !== value) return
        extras = undefined
        for (const fn of pickerListeners) fn()
      }
    },
  }
  const botListeners = new Set<() => void>()
  let enabledServices = { bots:false, memory:false }
  const bots = {
    get: () => enabledServices,
    subscribe(fn: () => void) { botListeners.add(fn); return () => { botListeners.delete(fn) } },
    mount(role: keyof typeof enabledServices) {
      const apply = (enabled:boolean) => {
        enabledServices = { ...enabledServices, [role]:enabled }
        for (const fn of botListeners) fn()
      }
      apply(true)
      return () => apply(false)
    },
  }
  feature('openvulcan-memory', () => ctx.inject(['slots','locale','sessions','uiWorkspace','layout','remote','connection','modelDirectories'], scope => {
    const memory = installMemory(scope, memoryLogo, picker)
    scope.effect(() => bots.mount('memory'), 'OpenVulcan memory')
    scope.slots.inject(memorySlot, () => scope.slots.register({
      name:memorySlot, id:'openvulcan-memory', order:11.6, label:memory.title, inject:()=>({}),
    }, memory.Page))
  }))
  feature('openvulcan-collaboration', () => ctx.inject(['slots', 'locale', 'sessions', 'uiWorkspace', 'layout', 'remote', 'connection', 'modelDirectories'], scope => {
    const id = 'openvulcan-collaboration'
    scope.effect(() => scope.locale.register(id, collabLocales), 'OpenVulcan collaboration locales')
    const text = scope.locale.bind(id)
    const assistant = installAssistant(scope, collaborationLogo, picker, (kind, body, open) => alerts?.assistant(kind, body, open),
      (back, target) => <Workflows key={target?.id ?? 'all'} scope={target} assistant={assistant} directory={scope.modelDirectories} sessions={scope.sessions}
        t={text} form={scope.configForms.get(section)} back={back}
        open={id => scope.uiWorkspace.openSession(id)} />)
    scope.effect(() => bots.mount('bots'), 'OpenVulcan Bots')
    scope.slots.inject(collaborationSlot, () => scope.slots.register({
      name: collaborationSlot, id, order: 11.5, label: () => text('title'),
      inject: () => ({ assistant, directory: scope.modelDirectories, t: text, sessions: scope.sessions, form: scope.configForms.get(section),
        open: (session: string) => scope.uiWorkspace.openSession(session) }),
    }, CollaborationPage))
    scope.inject(['slots', 'settingsNavigation'], ({slots,settingsNavigation}) => {
      slots.inject('shell.overlay', () => slots.register({name:'shell.overlay', id, order:14,
        inject: () => ({ t:text, open:assistant.openWorkflows })}, DueNotice))
    })
  }))
  feature('openvulcan-usage', () => ctx.inject(['slots', 'locale'], scope => {
    const id = 'openvulcan-usage'
    scope.effect(() => scope.locale.register(id, usageLocales), 'OpenVulcan usage locales')
    const text = scope.locale.bind(id)
    shortcut(scope, id, 32, () => text('title'), UsageIcon)
    scope.slots.inject(usageSlot, () => scope.slots.register({
      name: usageSlot, id, order: 14, label: () => text('title'), inject: () => ({ t: text, bots }),
    }, UsagePage))
  }))
  feature('openvulcan-git', () => ctx.inject(['slots', 'locale', 'sidebarRight'], scope => mountGit(scope as unknown as GitClient)))
  feature('openvulcan-optimization', () => ctx.inject(['slots', 'locale', 'sessions'], scope => {
    const id = 'openvulcan-optimization'
    const sessions = scope.sessions
    scope.effect(() => scope.locale.register(id, optimizationLocales), 'OpenVulcan optimization locales')
    const text = scope.locale.bind(id)
    scope.slots.inject(optimizationSlot, () => scope.slots.register<OptimizationProps>({
      name: optimizationSlot, id, order: 17, label: () => text('title'), inject: () => ({ t: text, sessions }),
    }, OptimizationPage))
  }))
  feature('openvulcan-archive', () => ctx.inject(['slots', 'locale', 'sessions'], scope => {
    const id = 'openvulcan-archive'
    const sessions = scope.sessions
    scope.effect(() => scope.locale.register(id, archiveLocales), 'OpenVulcan archive locales')
    const text = scope.locale.bind(id)
    scope.slots.inject(archiveSlot, () => scope.slots.register<ArchiveProps>({
      name: archiveSlot, id, order: 16, label: () => text('title'), inject: () => ({ t: text, sessions }),
    }, ArchivePage))
  }))
  feature('openvulcan-notifications', () => ctx.inject(['slots', 'locale', 'sessions', 'uiWorkspace', 'layout', 'remote'], scope => {
    const id = 'openvulcan-notifications'
    scope.effect(() => scope.locale.register(id, noticeLocales), 'OpenVulcan notification locales')
    const text = scope.locale.bind(id)
    const store = notifications(scope, text)
    scope.effect(() => {
      alerts = store
      return () => {
        if (alerts === store) alerts = undefined
        store.dispose()
      }
    }, 'OpenVulcan system notifications')
    scope.slots.inject(notificationsSlot, () => scope.slots.register<NoticeProps>({
      name: notificationsSlot, id, order: 15, label: () => text('title'), inject: () => ({ store, t: text }),
    }, NotificationsPage))
  }))
  feature(projectSection, () => ctx.inject(['slots', 'locale', 'workspaces', 'contextMenus'], scope => {
    const { slots } = scope
    const id = projectSection
    scope.effect(() => scope.locale.register(id, groupLocales), 'OpenVulcan project group locales')
    const text = scope.locale.bind(id)
    const conversation = scope.locale.bind('conversation')
    const store = new GroupStore(scope.configForms.get(section), scope.workspaces.list, () => conversation('workspace.defaultName'))
    const props = { store, t: text }
    const view = () => slots.entriesOfSlot('sidebar.workspaces')[0]?.store?.create()
    const watchView = (notify: () => void) => {
      let detach = view()?.subscribe(notify)
      const off = slots.subscribe('sidebar.workspaces', () => {
        detach?.()
        detach = view()?.subscribe(notify)
        notify()
      })
      return () => { detach?.(); off() }
    }
    scope.effect(() => {
      const sheet = document.createElement('style')
      sheet.textContent = groupStyles
      document.head.appendChild(sheet)
      return () => sheet.remove()
    }, 'OpenVulcan project group styles')
    slots.inject(projectGroupsSlot, () => slots.register<GroupProps, Picker>({
      name: projectGroupsSlot, id, order: 13, label: () => text('title'), inject: () => props,
    }, GroupsPage))
    slots.inject('shell.overlay', () => slots.register<GroupProps & { view: typeof view; watchView: typeof watchView }, Picker>({
      name: 'shell.overlay', id, order: 13, inject: () => ({ ...props, view, watchView }),
    }, SidebarLayer))
    scope.effect(() => scope.contextMenus.register({
      id, target: 'workspace', order: 200, resolve: ({ workspaceId }) => store.menu(text, workspaceId),
    }), 'OpenVulcan workspace group menu')
  }))
  const settingsPage = installSettings(ctx, t)
  feature('openvulcan-theme', () => ctx.inject(['theme', 'configForms'], scope => installAppearance(scope, t, settingsPage)))
  feature('openvulcan-model-manager', () => ctx.inject(
    ['remote', 'remote.settings', 'remote.models', 'remote.llm', 'remote.credentials', 'settingsSchema'],
    scope => installModels(scope, t, detection, picker.share)))
}

function installModels(ctx: Client, t: Translate, detection: DetectionLink, share: Parameters<typeof installPicker>[3]) {
  const workspace = new ModelWorkspace(ctx, ctx.remote)
  ctx.effect(() => workspace.listing.attach(ctx.remote), 'OpenVulcan model directory')
  ctx.effect(() => workspace.media.attach(ctx.remote), 'OpenVulcan media directory')
  ctx.effect(() => workspace.usage.attach(ctx.remote), 'OpenVulcan usage')
  ctx.inject(['slots', 'modelDirectories', 'configForms'], scope => installPicker(scope, t, workspace, share))
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'OpenVulcan model page lifetime')
  type Page = Parameters<typeof ModelPage>[0]
  // Web is optional. Installing or removing the host's Web plugin must not unload model management.
  // 网络服务独立挂载，关闭它时模型管理仍可用。
  ctx.inject(['remote:web'], child => {
    child.effect(() => workspace.web.attach(child.remote), 'OpenVulcan web providers')
  })
  ctx.slots.inject(modelsSlot, () => ctx.slots.register<Page>({
    name: modelsSlot, id: 'models', order: 10, label: () => t('nav'),
    inject: () => ({ remote: ctx.remote, schema: ctx.settingsSchema, t, detection,
      webText: ctx.locale.bind('settings.webSearch'), lifetime: lifetime.signal, workspace }),
  }, ModelPage))
}
