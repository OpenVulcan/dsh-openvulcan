import type { ComponentType } from 'react'
import { section } from '../../core/catalog.ts'
import type { ModelRemote, SettingsSchema } from '../../harness/providers.ts'
import { languages, type en, type Translate } from '../../model-manager/locales.ts'
import { ModelPage } from '../../model-manager/page.tsx'
import { installPicker } from '../../model-manager/account-picker.tsx'
import { ModelWorkspace } from '../../model-manager/navigation.ts'
import { installSettings, modelsSlot, type SettingsContext } from '../../settings/navigation.ts'
import { installAppearance, type AppearanceContext } from '../../theme/appearance.tsx'

type Navigation = ConstructorParameters<typeof ModelWorkspace>[0]
interface Client extends Navigation {
  inject(names: ['layout', 'slots', 'locale'], setup: (scope: SettingsContext) => void): void
  configForms: {
    whileServed(names: string[], mount: () => () => void): () => void
  }
  inject(names: ['theme', 'configForms'], setup: (scope: AppearanceContext) => void): Feature
  inject(names: ['slots', 'modelDirectories', 'configForms'], setup: (scope: Parameters<typeof installPicker>[0]) => void): void
  inject(names: string[], setup: (scope: Client) => void): Feature
  remote: ModelRemote
  settingsSchema: SettingsSchema
  effect(setup: () => () => void, label: string): void
  locale: {
    register(namespace: string, locales: Record<string, typeof en>): () => void
    bind(namespace: string): Translate
  }
  slots: {
    inject(name: string, setup: () => () => void): void
    register<T, Owner = unknown>(slot: {
      name: string; id: string; order: number; priority?: number; label?: () => string; inject(): T
    }, component: ComponentType<T & Owner>): () => void
  }
}

interface Feature { dispose(): void }
export const inject = ['slots', 'locale', 'configForms', 'layout']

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
  feature('openvulcan-theme', () => ctx.inject(['theme', 'configForms'], scope => installAppearance(scope, t)))
  feature('openvulcan-model-manager', () => ctx.inject(
    ['remote', 'remote.settings', 'remote.models', 'remote.llm', 'remote.credentials', 'settingsSchema'],
    scope => installModels(scope, t)))
  ctx.inject(['layout', 'slots', 'locale'], scope => installSettings(scope, t))
}

function installModels(ctx: Client, t: Translate) {
  const workspace = new ModelWorkspace(ctx)
  ctx.effect(() => workspace.usage.attach(ctx.remote), 'OpenVulcan usage')
  ctx.inject(['slots', 'modelDirectories', 'configForms'], scope => installPicker(scope, t, workspace))
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'OpenVulcan model page lifetime')
  type Page = Parameters<typeof ModelPage>[0]
  ctx.slots.inject(modelsSlot, () => ctx.slots.register<Page>({
    name: modelsSlot, id: 'models', order: 10, label: () => t('nav'),
    inject: () => ({ remote: ctx.remote, schema: ctx.settingsSchema, t, lifetime: lifetime.signal, workspace }),
  }, ModelPage))
}
