import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Context } from '@deepseek-ai/cordis'
import type { MediaProgress } from '../../model-catalog/media-stream.ts'
import { utilityService } from '../../media/utilities.ts'
import { portraitService } from '../../media/portraits.ts'
import { mediaSkills } from '../../media/skills.ts'
import { mediaList, selectedMedia } from '../../media/list.ts'
import { installCapabilitySkills } from '../../media/capabilities.ts'
import { catalogMedia, mediaProviders, type MediaProvider } from '../../media/catalog.ts'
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
  ctx.provide('openvulcanTaskService', id => plans?.service(id) ?? id)
  const library = installPublication(ctx, id => plans?.service(id) ?? id)
  installDetails(ctx, library, (id, model, signal) => plans?.speeds(id, model, signal))
  let refresh: (() => void) | undefined
  let listMedia: ((support: boolean, progress?: MediaProgress) => Promise<MediaProvider[]>) | undefined
  const catalog = installCatalog(ctx, () => { refresh?.(); plans?.refresh() }, async (support, progress) => listMedia?.(support, progress) ?? [])
  ctx.inject(['credentials', 'settings'], child => {
    child.provide('openvulcanUtilities', utilityService(child, catalog))
  })
  ctx.inject(['credentials', 'settings', 'fs', 'workingDirectory', 'sandboxPolicy'], child => {
    const media = () => catalogMedia(catalog, config.mediaExcluded.get(), config.mediaPreferences.get())
    const { register, invalidate } = child.openvulcanToolbox
    const providers = (support: boolean, progress?: MediaProgress) =>
      mediaProviders(child, catalog, support, 'configured', progress)
    const available = () => providers(false)
    const hideExternalVision = installCapabilitySkills(child, async action => selectedMedia(child, await available(), action))
    const images = imageExtension(child, catalog, media)
    child.provide('openvulcanBotPortraits', portraitService(child, catalog, media, available, images))
    register(child, [mediaList(child, available, hideExternalVision), images, ...minimaxExtensions(child, catalog, media),
      ...mediaSkills(child, catalog, media)])
    let native = catalogMedia(catalog, 'native')
    const extensions = installNativeExtensions(child, catalog, () => native)
    const refreshMedia = () => {
      native = catalogMedia(catalog, 'native')
      invalidate()
      void extensions()
    }
    child.on('openvulcan/media-updated', refreshMedia)
    refresh = refreshMedia
    listMedia = providers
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
