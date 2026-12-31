import { designAudioModels, type DesignModel } from './design-audio.ts'
import { inputEvidence, type ModelSpec, type Provider } from '../model-catalog/runtime.ts'
import type { DirectInput } from '../accounts/contracts.ts'

export function verifiedDesignInput(model: ModelSpec | undefined, kind: DirectInput | 'image', format?: string) {
  if (!model?.api) return false
  if (kind === 'video' && model.api !== 'openai-completions') return false
  if (kind === 'audio' && model.api !== 'openai-completions' && model.api !== 'openai-responses') return false
  const input = inputEvidence(model, kind)
  return !!input?.verified && (!format || input.formats.includes(format))
}

export function chatVideoPart(url: string) {
  return { type: 'video_url', video_url: { url } }
}

export function designReaders(doc: Provider): DesignModel[] {
  if (doc.provider !== 'open-design') return []
  const entry = doc.entries.find(e => e.binding.kind === 'plugin' && e.protocol === 'pi-ai.v1' &&
    e.binding.providerId === doc.provider)
  const readers = designAudioModels(doc)
  for (const model of entry?.models ?? []) {
    const { id, name } = model
    if (verifiedDesignInput(model, 'video')) {
      readers.push({ id, name, action: 'video_read', billing: 'api' })
    }
  }
  return readers
}

export function pdfPart(api: string, data: string) {
  if (api === 'anthropic-messages') return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data } }
  const file = { filename: 'attachment.pdf', file_data: 'data:application/pdf;base64,' + data }
  if (api === 'openai-responses') return { type: 'input_file', ...file }
  if (api === 'openai-completions') return { type: 'file', file }
  throw new Error('Unsupported PDF input protocol.')
}
