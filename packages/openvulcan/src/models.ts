import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Context } from '@deepseek-ai/cordis'
import { activeMedia } from '../../core/catalog.ts'
import { localRoutes } from '../../media/local.ts'
import { mediaSkills } from '../../media/skills.ts'
import { mediaProviders, type MediaProvider } from '../../media/catalog.ts'
import { installNativeExtensions } from '../../extensions/index.ts'
import { minimaxExtensions } from '../../media/minimax.ts'
import { imageExtension } from '../../media/index.ts'
import { installCatalog } from '../../model-catalog/host.ts'
import { installDetails } from '../../harness/details.ts'
import { installPublication } from '../../harness/publication.ts'
import { installPlan } from '../../provider-chatgpt/host.ts'

import { exposeFeature } from './feature.ts'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl', 'openvulcanToolbox', 'llm']

export function apply(ctx: Context) {
  exposeFeature(ctx)
  const config = ctx.openvulcanControl
  let plans: ReturnType<typeof installPlan> | undefined
  const library = installPublication(ctx, id => plans?.service(id) ?? id)
  installDetails(ctx, library)
  let refresh: (() => void) | undefined
  let listMedia: ((support: boolean) => Promise<MediaProvider[]>) | undefined
  const catalog = installCatalog(ctx, () => { refresh?.(); plans?.refresh() }, async support => listMedia?.(support) ?? [])
  ctx.inject(['credentials', 'settings', 'fs', 'workingDirectory', 'sandboxPolicy'], child => {
    const media = () => activeMedia(config.mediaEntries.get(), config.mediaModels.get())
    const { register, invalidate } = child.openvulcanToolbox
    register(child, [imageExtension(child, catalog, media), ...minimaxExtensions(child, catalog, media),
      ...mediaSkills(child, catalog, media)])
    const extensions = installNativeExtensions(child, catalog, media)
    const refreshMedia = () => { invalidate(); void extensions() }
    refresh = refreshMedia
    listMedia = async support => mediaProviders(child, catalog, support, await localRoutes(child, catalog))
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
    plans = update
    child.effect(() => () => { if (plans === update) plans = undefined }, 'OpenVulcan plan refresh')
  })
}
