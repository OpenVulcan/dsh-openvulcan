import type { ComponentType } from 'react'
import { section } from '../../core/catalog.ts'
import type { ModelRemote, SettingsSchema } from '../../harness/providers.ts'
import { en, zh, type Translate } from '../../model-manager/locales.ts'
import { ModelPage } from '../../model-manager/page.tsx'
import { installPicker } from '../../model-manager/account-picker.tsx'
import { ModelWorkspace } from '../../model-manager/navigation.ts'
import layout from '../../model-manager/fullscreen.css'
import { installAppearance, type AppearanceContext } from '../../theme/appearance.tsx'

type Navigation = ConstructorParameters<typeof ModelWorkspace>[0]
interface Client extends Navigation {
  inject(names: ['theme', 'configForms'], setup: (scope: AppearanceContext) => void): void
  inject(names: string[], setup: (scope: Parameters<typeof installPicker>[0]) => void): void
  remote: ModelRemote
  settingsSchema: SettingsSchema
  effect(setup: () => () => void, label: string): void
  locale: {
    register(namespace: string, locales: Record<string, typeof en>): () => void
    bind(namespace: string): Translate
  }
  slots: Navigation['slots'] & {
    inject(name: string, setup: () => () => void): void
    register<T, Owner = unknown>(slot: {
      name: string; id: string; order: number; priority?: number; label?: () => string; inject(): T
    }, component: ComponentType<T & Owner>): () => void
  }
}

export const inject = ['slots', 'locale', 'remote', 'remote.settings', 'remote.models', 'remote.llm', 'remote.credentials', 'settingsSchema']

export function apply(ctx: Client) {
  ctx.effect(() => ctx.locale.register(section, { en, zh }), 'OpenVulcan locales')
  const t = ctx.locale.bind(section)
  ctx.inject(['theme', 'configForms'], scope => installAppearance(scope, t))
  const workspace = new ModelWorkspace(ctx)
  ctx.effect(() => workspace.usage.attach(ctx.remote), 'OpenVulcan usage')
  ctx.inject(['slots', 'modelDirectories'], scope => installPicker(scope, t, workspace))
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'OpenVulcan model page lifetime')
  const action = 'settings.action'
  ctx.slots.inject(action, () => ctx.slots.register({
    name: action, id: section + '-layout', order: -10, inject: () => ({}),
  }, () => <style>{layout}</style>))
  const icon = 'settings.section.icon'
  ctx.slots.inject(icon, () => ctx.slots.register({
    name: icon, id: 'models', order: 10, priority: -10, inject: () => ({}),
  }, () => <svg data-ov-model-nav="" width="16" height="16" viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round">
    <path d="m8 1 6.5 3.5L8 8 1.5 4.5 8 1ZM1.5 8 8 11.5 14.5 8m-13 3.5L8 15l6.5-3.5" />
  </svg>))
  // The host selects the lowest priority for each list id and restores the former entry on disposal.
  // 同一设置 ID 只渲染优先级数值最小的一项，插件卸载即恢复原页面。
  const slot = 'settings.section'
  type Page = Parameters<typeof ModelPage>[0]
  ctx.slots.inject(slot, () => ctx.slots.register<Omit<Page, 'close'>, Pick<Page, 'close'>>({
    name: slot, id: 'models', order: 10, priority: -10, label: () => t('nav'),
    inject: () => ({ remote: ctx.remote, schema: ctx.settingsSchema, t, lifetime: lifetime.signal, workspace }),
  }, ModelPage))
}
