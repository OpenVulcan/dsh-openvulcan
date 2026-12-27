import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Visibility } from '../../core/catalog.ts'
import { mediaProviders, type MediaProvider } from '../../media/catalog.ts'
import { installNativeExtensions } from '../../extensions/index.ts'
import { minimaxExtensions } from '../../media/minimax.ts'
import { imageExtension } from '../../media/index.ts'
import { installToolbox } from '../../toolbox/index.ts'
import { installCatalog } from '../../model-catalog/host.ts'
import { installDetails } from '../../harness/details.ts'
import { automaticWindow, type WindowPreferences } from '../../provider-chatgpt/windows.ts'
import { installPlan } from '../../provider-chatgpt/host.ts'
import { appearanceDefaults, skinChoices } from '../../theme/options.ts'

export const inject = ['llm']
export const Config = z.object({
  models: z.dict(z.boolean()).default({}).volatile(),
  mediaModels: z.dict(z.boolean()).default({}).volatile(),
  contextWindows: z.dict(z.number().step(1).min(automaticWindow)).default({}).volatile(),
  compactThreshold: z.number().step(1).min(0).default(0).volatile(),
  skin: z.union(skinChoices).default(appearanceDefaults.skin).volatile(),
  squareCorners: z.boolean().default(appearanceDefaults.squareCorners).volatile(),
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
    const media = () => config.mediaModels.get()
    const invalidate = installToolbox(child, [imageExtension(child, catalog, media), ...minimaxExtensions(child, catalog, media)])
    const extensions = installNativeExtensions(child, catalog, media)
    const refreshMedia = () => { invalidate(); void extensions() }
    refresh = refreshMedia
    listMedia = () => mediaProviders(child, catalog)
    child.effect(() => () => {
      if (refresh === refreshMedia) {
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
}
