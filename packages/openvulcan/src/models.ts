import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Context } from '@deepseek-ai/cordis'
import { mediaProviders, type MediaProvider } from '../../media/catalog.ts'
import { installNativeExtensions } from '../../extensions/index.ts'
import { minimaxExtensions } from '../../media/minimax.ts'
import { imageExtension } from '../../media/index.ts'
import { installToolbox } from '../../toolbox/index.ts'
import { installCatalog } from '../../model-catalog/host.ts'
import { installDetails } from '../../harness/details.ts'
import { installPlan } from '../../provider-chatgpt/host.ts'

import { exposeFeature } from './feature.ts'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl', 'llm']

export function apply(ctx: Context) {
  exposeFeature(ctx)
  const config = ctx.openvulcanControl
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
