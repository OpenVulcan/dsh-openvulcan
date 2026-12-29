import type { MediaModel, MediaProvider } from '../media/catalog.ts'
import type { Translate } from './locales.ts'

export const mediaGroups = [
  { title: 'mediaFind', items: ['search', 'fetch'] },
  { title: 'mediaUnderstand', items: ['vision', 'video_read', 'audio_read'] },
  { title: 'mediaCreate', items: ['image_gen', 'video_gen', 'audio_gen', 'music_gen', 'model_3d'] },
  { title: 'mediaVoice', items: ['speech', 'transcribe'] },
] as const

export type MediaNode = typeof mediaGroups[number]['items'][number]
export const mediaLabels = {
  audio_gen: 'mediaAudioGen', music_gen: 'mediaMusic', model_3d: 'media3d',
  search: 'mediaSearch', fetch: 'mediaFetch',
  vision: 'mediaVision', video_read: 'mediaVideoRead', audio_read: 'mediaAudioRead',
  image_gen: 'mediaImage', video_gen: 'mediaVideo', speech: 'mediaSpeech', transcribe: 'mediaTranscribe',
} as const satisfies Record<MediaNode, Parameters<Translate>[0]>

export function mediaTree(providers: MediaProvider[], support = false) {
  const result = new Map<MediaNode, { providers: MediaProvider[]; available: number; total: number }>()
  for (const group of mediaGroups) {
    for (const id of group.items) result.set(id, { providers: [], available: 0, total: 0 })
  }
  for (const provider of providers) {
    const sections = new Map<MediaNode, MediaModel[]>()
    for (const model of provider.models) {
      if (model.unavailable && !support) continue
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
      if (!model.unavailable) node.available++
    }
  }
  return result
}
