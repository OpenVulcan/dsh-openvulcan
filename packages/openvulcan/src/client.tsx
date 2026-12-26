import type { ComponentType } from 'react'
import { section } from '../../core/catalog.ts'
import type { NativeRemote } from '../../harness/native.ts'
import { en, zh, type Translate } from '../../model-manager/locales.ts'
import { ModelPage } from '../../model-manager/page.tsx'
import { installPicker } from '../../model-manager/account-picker.tsx'
import { codexId } from '../../accounts/contracts.ts'
import { CodexUsage } from '../../model-manager/usage.tsx'
import layout from '../../model-manager/fullscreen.css'

interface Client {
  inject(names: string[], setup: (scope: Parameters<typeof installPicker>[0]) => void): void
  remote: NativeRemote
  effect(setup: () => () => void, label: string): void
  locale: {
    register(namespace: string, locales: Record<string, typeof en>): () => void
    bind(namespace: string): Translate
  }
  slots: {
    inject(name: string, setup: () => () => void): void
    register(slot: { name: 'settings.models.provider-card'; key: string },
      component: ComponentType<{ provider: { provider: string; declared?: boolean }; configured: boolean }>): () => void
    register<T>(slot: {
      name: string; id: string; order: number; inject(): T
    }, component: ComponentType<T>): () => void
  }
}

export const inject = ['slots', 'locale', 'remote', 'remote.settings', 'remote.models', 'remote.llm']

export function apply(ctx: Client) {
  ctx.effect(() => ctx.locale.register(section, { en, zh }), 'OpenVulcan locales')
  const t = ctx.locale.bind(section)
  ctx.inject(['slots', 'modelDirectories'], scope => installPicker(scope, t))
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort(), 'OpenVulcan model page lifetime')
  const action = 'settings.action'
  ctx.slots.inject(action, () => ctx.slots.register({
    name: action, id: section + '-layout', order: -10, inject: () => ({}),
  }, () => <style>{layout}</style>))
  const card = 'settings.models.provider-card'
  ctx.slots.inject(card, () => ctx.slots.register({ name: card, key: 'llm-pi-ai' },
    ({ provider, configured }) => configured && provider.provider === codexId && provider.declared === false
      ? <div className="ov-native-quota"><CodexUsage id={codexId} t={t} remote={ctx.remote} /></div> : null))
  // Extend the existing Models page instead of creating a duplicate navigation entry.
  // 沿用原生模型设置入口，避免重复注册导航。
  const slot = 'settings.models.footer'
  ctx.slots.inject(slot, () => ctx.slots.register({
    name: slot, id: section, order: -10,
    inject: () => ({ remote: ctx.remote, t, lifetime: lifetime.signal }),
  }, ModelPage))
}
