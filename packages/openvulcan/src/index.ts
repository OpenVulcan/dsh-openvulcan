import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Context } from '@deepseek-ai/cordis'
import type { LlmAdapter } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'
import { enabled, type Visibility } from '../../core/catalog.ts'
import { MockAdapter } from '../../provider-mock/adapter.ts'
import { mock } from '../../provider-mock/catalog.ts'
import { mediaProviders, type MediaProvider } from '../../media/catalog.ts'
import { imageExtension } from '../../media/index.ts'
import { installToolbox } from '../../toolbox/index.ts'
import { installCatalog } from '../../model-catalog/host.ts'
import { installDetails } from '../../harness/details.ts'
import { automaticWindow, type WindowPreferences } from '../../provider-chatgpt/windows.ts'
import { installPlan } from '../../provider-chatgpt/host.ts'
import { providers } from './providers.ts'

export const inject = ['llm']
export const Config = z.object({
  models: z.dict(z.boolean()).default({}).volatile(),
  mediaModels: z.dict(z.boolean()).default({}).volatile(),
  contextWindows: z.dict(z.number().step(1).min(automaticWindow)).default({}).volatile(),
  compactThreshold: z.number().step(1).min(0).default(0).volatile(),
})

export function apply(ctx: Context, config: {
  models: { get(): Visibility }
  mediaModels: { get(): Visibility }
  contextWindows: { get(): WindowPreferences }
  compactThreshold: { get(): number }
}) {
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
  installDetails(ctx)
  let refresh: (() => void) | undefined
  let listMedia: (() => Promise<MediaProvider[]>) | undefined
  let refreshPlans: (() => void) | undefined
  const catalog = installCatalog(ctx, () => { refresh?.(); refreshPlans?.() }, async () => listMedia?.() ?? [])
  ctx.inject(['credentials', 'settings', 'fs', 'workingDirectory', 'sandboxPolicy'], child => {
    const invalidate = installToolbox(child, [imageExtension(child, catalog, () => config.mediaModels.get())])
    refresh = invalidate
    listMedia = () => mediaProviders(child, catalog)
    child.effect(() => () => {
      if (refresh === invalidate) {
        refresh = undefined
        listMedia = undefined
      }
    }, 'OpenVulcan media')
  })
  const flags = () => config.models.get()
  ctx.inject(['credentials', 'settings'], child => {
    const update = installPlan(child, flags, () => config.contextWindows.get(), catalog, () => config.compactThreshold.get())
    refreshPlans = update
    child.effect(() => () => { if (refreshPlans === update) refreshPlans = undefined }, 'OpenVulcan plan refresh')
  })
  const adapters = new Map<string, LlmAdapter>([[mock.id, new MockAdapter(flags)]])
  for (const provider of providers) {
    const adapter = adapters.get(provider.id)
    if (!adapter) throw new Error('Missing adapter for ' + provider.id)
    ctx.llm.registerAdapter([provider.id], adapter)
    const snapshot = () => {
      const current = flags()
      return provider.models.map(model => enabled(provider, model, current)).join(',')
    }
    let previous = snapshot()
    ctx.on('loader/volatile-update', () => {
      const current = snapshot()
      if (current === previous) return
      previous = current
      ctx.emit('llm/models-updated', provider.id)
    })
  }
}
