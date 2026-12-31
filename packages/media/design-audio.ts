import { object } from '../extensions/http.ts'
import { inputEvidence, type MediaEntry, type ModelSpec, type Provider } from '../model-catalog/runtime.ts'
import type { Generation } from './design-plans.ts'
import type { Rule } from './manifest.ts'

export type AudioProtocol = 'openai-responses' | 'openai-completions'
export const audioFormats = ['wav', 'mp3'] as const
type MediaModel = MediaEntry['models'][number]
export type DesignModel = Omit<MediaModel, 'action' | 'generation' | 'design'> & {
  generation?: Generation; audioFormats?: AudioFormat[]
  action: MediaModel['action'] | 'video_read'; audioApi?: AudioProtocol; unverified?: boolean
}

export type AudioFormat = typeof audioFormats[number]
export function designAudioInput(model: ModelSpec | undefined) {
  const api = model?.api
  if (api !== 'openai-responses' && api !== 'openai-completions') return
  const input = inputEvidence(model, 'audio')
  if (!input || input.failed) return
  const formats = audioFormats.filter(f => input.formats.includes(f))
  if (formats.length) return { audioApi: api, audioFormats: formats, unverified: !input.verified } as const
}

export function chatAudioPart(format: typeof audioFormats[number], data: string) {
  return { type: 'input_audio', input_audio: { data, format } }
}

export function designAudioModels(doc: Provider): DesignModel[] {
  if (doc.provider !== 'open-design') return []
  const entry = doc.entries.find(e => e.binding.kind === 'plugin' && e.protocol === 'pi-ai.v1' &&
    e.binding.providerId === doc.provider)
  return entry?.models.flatMap<DesignModel>(model => {
    const input = designAudioInput(model)
    if (!input) return []
    return [{ id: model.id, name: model.name, action: 'audio_read', billing: 'api', ...input }]
  }) ?? []
}

export function audioTemplate(api: AudioProtocol, model: string, format: typeof audioFormats[number]): Pick<Rule, 'path' | 'file' | 'body'> {
  if (api === 'openai-responses') {
    return { path: 'responses', file: { format, encoding: 'data-url' },
      body: { model, store: false, input: [{ role: 'user', content: [
        { type: 'input_text', text: '$prompt' }, { type: 'input_audio', audio_url: '$file' },
      ] }] } }
  }
  return { path: 'chat/completions', file: { format, encoding: 'base64' },
    body: { model, messages: [{ role: 'user', content: [
      { type: 'text', text: '$prompt' }, chatAudioPart(format, '$file'),
    ] }] } }
}

export function audioAnswer(api: AudioProtocol, response: unknown) {
  if (object(response) && !response.error) {
    if (api === 'openai-responses' && response.status === 'completed' && Array.isArray(response.output)) {
      const answer = response.output.flatMap(item => object(item) && item.type === 'message' &&
        item.role === 'assistant' && Array.isArray(item.content) ? item.content.flatMap(part =>
          object(part) && part.type === 'output_text' && typeof part.text === 'string' ? [part.text] : []) : []).join('\n')
      if (answer.trim()) return answer
    } else if (api === 'openai-completions' && Array.isArray(response.choices)) {
      const answer = response.choices[0]?.message?.content
      if (typeof answer === 'string' && answer.trim()) return answer
    }
  }
  throw new Error('OpenDesign returned no audio analysis.')
}
