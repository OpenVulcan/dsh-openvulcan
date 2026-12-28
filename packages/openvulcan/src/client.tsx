import { useLayoutEffect, type ComponentType } from 'react'
import { section } from '../../core/catalog.ts'
import type { ModelRemote, SettingsSchema } from '../../harness/providers.ts'
import { languages, type en, type Translate } from '../../model-manager/locales.ts'
import { ModelPage } from '../../model-manager/page.tsx'
import { installPicker } from '../../model-manager/account-picker.tsx'
import { ModelWorkspace } from '../../model-manager/navigation.ts'
import { EnvironmentPage, RequestPanel, type Owner } from '../../environment/page.tsx'
import { envLocales, type EnvText } from '../../environment/locales.ts'
import { SkillsPage } from '../../skills/page.tsx'
import { skillLocales, type SkillText } from '../../skills/locales.ts'
import { EnvironmentIcon, SkillsIcon } from '../../settings/page.tsx'
import { environmentSlot, installSettings, modelsSlot, skillsSlot, type SettingsContext } from '../../settings/navigation.ts'
import { installAppearance, type AppearanceContext } from '../../theme/appearance.tsx'

type Navigation = ConstructorParameters<typeof ModelWorkspace>[0]
interface Client extends Navigation {
  inject(names: ['slots', 'settingsNavigation'], setup: (scope: Pick<Client, 'slots'> & { settingsNavigation: NonNullable<ReturnType<Navigation['get']>> }) => void): Feature
  inject(names: ['layout', 'slots', 'locale'], setup: (scope: SettingsContext) => void): void
  configForms: {
    whileServed(names: string[], mount: () => () => void): () => void
  }
  inject(names: ['theme', 'configForms', 'connection'], setup: (scope: AppearanceContext) => void): Feature
  inject(names: ['slots', 'modelDirectories', 'configForms'], setup: (scope: Parameters<typeof installPicker>[0]) => void): void
  inject(names: string[], setup: (scope: Client) => void): Feature
  remote: ModelRemote
  settingsSchema: SettingsSchema
  effect(setup: () => () => void, label: string): void
  locale: {
    register(namespace: 'openvulcan-skills', locales: typeof skillLocales): () => void
    bind(namespace: 'openvulcan-skills'): SkillText
    register(namespace: 'openvulcan-environment', locales: typeof envLocales): () => void
    bind(namespace: 'openvulcan-environment'): EnvText
    register(namespace: string, locales: Record<string, typeof en>): () => void
    bind(namespace: 'settings.webSearch'): import('../../model-manager/web-providers.tsx').WebText
    bind(namespace: string): Translate
  }
  slots: {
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

export function apply(ctx: Client) {
  ctx.effect(() => ctx.locale.register(section, languages), 'OpenVulcan locales')
  const t = ctx.locale.bind(section)
  // DSH loads one client per package. Each subplugin has its own Cordis
  // lifetime, tied to its host registration rather than a second UI switch.
  // 一个包只加载一次客户端。各子插件跟随各自宿主注册项独立挂载和释放。
  const feature = (id: string, start: () => Feature) => ctx.effect(() =>
    ctx.configForms.whileServed([id], () => {
      const instance = start()
      return () => { void instance.dispose() }
    }), id)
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
  feature('openvulcan-theme', () => ctx.inject(['theme', 'configForms', 'connection'], scope => installAppearance(scope, t)))
  feature('openvulcan-model-manager', () => ctx.inject(
    ['remote', 'remote.settings', 'remote.models', 'remote.llm', 'remote.credentials', 'settingsSchema'],
    scope => installModels(scope, t)))
  ctx.inject(['layout', 'slots', 'locale'], scope => installSettings(scope, t))
}

function installModels(ctx: Client, t: Translate) {
  const workspace = new ModelWorkspace(ctx, ctx.remote)
  ctx.effect(() => workspace.usage.attach(ctx.remote), 'OpenVulcan usage')
  ctx.inject(['slots', 'modelDirectories', 'configForms'], scope => installPicker(scope, t, workspace))
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'OpenVulcan model page lifetime')
  type Page = Parameters<typeof ModelPage>[0]
  // Web is optional. Installing or removing the host's Web plugin must not unload model management.
  // 网络服务独立挂载，关闭它时模型管理仍可用。
  const watchWeb: Page['watchWeb'] = mount => {
    const instance = ctx.inject(['remote:web'], child => {
      child.effect(() => mount(child.remote), 'OpenVulcan web providers')
    })
    return () => { void instance.dispose() }
  }
  ctx.slots.inject(modelsSlot, () => ctx.slots.register<Page>({
    name: modelsSlot, id: 'models', order: 10, label: () => t('nav'),
    inject: () => ({ remote: ctx.remote, schema: ctx.settingsSchema, t, watchWeb,
      webText: ctx.locale.bind('settings.webSearch'), lifetime: lifetime.signal, workspace }),
  }, ModelPage))
}
