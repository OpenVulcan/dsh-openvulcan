import type { ComponentType } from 'react'
import { section } from '../../core/catalog.ts'
import type { NativeRemote } from '../../harness/native.ts'
import { en, zh, type Translate } from '../../model-manager/locales.ts'
import { ModelPage } from '../../model-manager/page.tsx'
import { installPicker } from '../../model-manager/account-picker.tsx'
import { providers } from './providers.ts'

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
  // The settings navigation enumerates all registrations, including shadowed ones.
  // 设置导航会列出被覆盖的注册项，使用原生模型页的扩展位，避免重复入口。
  const slot = 'settings.models.footer'
  ctx.slots.inject(slot, () => ctx.slots.register({
    name: slot, id: section, order: -10,
    inject: () => ({ remote: ctx.remote, providers, t, lifetime: lifetime.signal }),
  }, ModelPage))
}
