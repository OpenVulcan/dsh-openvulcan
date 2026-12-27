import type { Visibility } from '../core/catalog.ts'
import type { MediaModel, MediaProvider } from '../media/catalog.ts'
import type { Translate } from './locales.ts'

export const mediaGroups = [
  { title: 'mediaFind', items: ['search', 'fetch'] },
  { title: 'mediaUnderstand', items: ['vision', 'video_read', 'audio_read'] },
  { title: 'mediaCreate', items: ['image_gen', 'video_gen'] },
  { title: 'mediaVoice', items: ['speech', 'transcribe'] },
] as const

export type MediaNode = typeof mediaGroups[number]['items'][number]
export const mediaLabels = {
  search: 'mediaSearch', fetch: 'mediaFetch',
  vision: 'mediaVision', video_read: 'mediaVideoRead', audio_read: 'mediaAudioRead',
  image_gen: 'mediaImage', video_gen: 'mediaVideo', speech: 'mediaSpeech', transcribe: 'mediaTranscribe',
} as const satisfies Record<MediaNode, Parameters<Translate>[0]>

// The caller selects configured or discoverable entries. OpenAI Images places actions on the
// model itself and shares one switch between generation and editing.
// 按当前视图对已配置或可发现的条目分类。OpenAI 图片模型由动作列表声明生图和编辑，共用原来的开关。
export function mediaTree(providers: MediaProvider[], enabled: Visibility) {
  const result = new Map<MediaNode, { providers: MediaProvider[]; active: number; total: number }>()
  for (const group of mediaGroups) {
    for (const id of group.items) result.set(id, { providers: [], active: 0, total: 0 })
  }
  for (const provider of providers) {
    const sections = new Map<MediaNode, MediaModel[]>()
    for (const model of provider.models) {
      const action = model.operation ?? (model.actions.length ? 'image_gen' : undefined)
      if (!action) continue
      const node = result.get(action)
      if (!node) continue
      let models = sections.get(action)
      if (!models) {
        models = []
        sections.set(action, models)
        node.providers.push({ ...provider, models })
      }
      models.push(model)
      node.total++
      if (!model.unavailable && enabled[model.key] === true) node.active++
    }
  }
  return result
}
