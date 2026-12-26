import type { ComponentType } from 'react'
import { section } from '../../core/catalog.ts'
import type { Remote } from '../../harness/settings.ts'
import { en, zh, type Translate } from '../../model-manager/locales.ts'
import { Mark, ModelPage } from '../../model-manager/page.tsx'
import { providers } from './providers.ts'

interface Client {
  remote: Remote
  effect(setup: () => () => void, label: string): void
  locale: {
    register(namespace: string, locales: Record<string, typeof en>): () => void
    bind(namespace: string): Translate
  }
  slots: {
    inject(name: string, setup: () => () => void): void
    register<T>(slot: {
      name: string; id: string; order?: number; label?(): string; locale?: string; inject?(): T
    }, component: ComponentType<T>): () => void
  }
}

export const inject = ['slots', 'locale', 'remote', 'remote.settings']

export function apply(ctx: Client) {
  ctx.effect(() => ctx.locale.register(section, { en, zh }), 'OpenVulcan locales')
  const t = ctx.locale.bind(section)
  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section', id: section, order: 11, label: () => t('nav'), locale: section,
    inject: () => ({ remote: ctx.remote, providers, t }),
  }, ModelPage))
  ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon', id: section,
  }, Mark))
}
