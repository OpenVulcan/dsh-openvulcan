import type { Context } from '@deepseek-ai/cordis'
import type { Catalog, MediaEntry } from '../model-catalog/runtime.ts'
import type { Visibility } from '../core/catalog.ts'
import { object } from '../provider-chatgpt/protocol.ts'
import { mediaAccounts, type Resolved } from './local.ts'
import { mediaKey, jsonLimit } from './minimax.ts'
import type { Rule, Target } from './manifest.ts'

type Model = MediaEntry['models'][number]
export const stepCharacters = 1000
export const stepRate = 24000
export const asrPath = 'audio/asr/sse'

// Count the published character weights locally for binary responses. Never retain synthesis text.
// 二进制响应没有用量字段，在本地按原厂字符权重计量，不保存合成文本。
export function stepSpeechUnits(model: string, text: string) {
  const v3 = model === 'stepaudio-3-tts' || model === 'stepaudio-3-gen'
  if (!v3 && model !== 'stepaudio-2.5-tts' && model !== 'step-tts-mini') return {}
  let characters = 0
  for (const c of text) {
    if (/\p{Script=Han}/u.test(c)) characters += v3 ? 3 : 1
    else if (v3) characters += /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(c) ? 2.5 : 1
    else if (/[a-zA-Z\p{P}]/u.test(c)) characters += 0.5
    else return {}
  }
  return { characters }
}

export function stepVoices(model: string) {
  return model === 'stepaudio-3-gen' ? ['Narrator'] : ['cixingnansheng']
}
export function synthesis(model: string, text: string, voice: string, format: 'mp3' | 'pcm') {
  const settings = { model, response_format: format, sample_rate: stepRate }
  if (model === 'stepaudio-3-gen') {
    return { path: 'audio/generate', body: { ...settings, task: 'text_to_audio',
      roles: [{ name: voice, description: 'Clear, natural speaking voice' }], scripts: [{ speaker: voice, text }] } }
  }
  return { path: 'audio/speech', body: { ...settings, input: text, voice } }
}

export function transcription(model: string, data: string, language?: string) {
  return { audio: { data, input: { format: { type: 'wav' },
    transcription: { model, enable_itn: true, ...(language && language !== 'auto' ? { language } : {}) } } } }
}

// Deltas can repeat words. Only the terminal event is authoritative, including on a truncated connection.
// 增量可能重复，只有结束事件提供完整转写，连接中断时不可拼接增量充当结果。
export async function transcript(response: Response) {
  if (!response.ok || !response.body || response.headers.get('content-type')?.split(';')[0]?.trim() !== 'text/event-stream') {
    await response.body?.cancel()
    throw new Error('Invalid StepAudio event stream.')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let size = 0, pending = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > jsonLimit) throw new Error('StepAudio response too large.')
      pending += decoder.decode(value, { stream: true })
      const events = pending.split(/\r?\n\r?\n/)
      pending = events.pop()!
      for (const event of events) {
        const data = event.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5)).join('\n')
        if (!data.trim()) continue
        let payload: unknown
        try { payload = JSON.parse(data) } catch { throw new Error('Invalid StepAudio event.') }
        if (object(payload) && payload.type === 'transcript.text.done' && typeof payload.text === 'string') {
          return { text: payload.text }
        }
        if (!object(payload) || payload.type !== 'transcript.text.delta') throw new Error('StepAudio transcription failed.')
      }
    }
    throw new Error('Missing final StepAudio transcript.')
  } finally { await reader.cancel().catch(() => {}) }
}

export function stepRule(account: Target, model: Model): Rule {
  const { action, id, name } = model
  const base = { provider: account.provider, account: account.account, action, model: id, name,
    id: mediaKey(account.provider, model) + '/' + account.account, auth: 'bearer', protocol: 'json' } as const
  if (action === 'speech') return { ...base, ...synthesis(id, '$prompt', '$option.voice', 'mp3'),
    options: { voice: stepVoices(id) }, result: { type: 'binary', format: 'mp3' } }
  if (action === 'audio_read') return { ...base, path: 'chat/completions', file: { format: 'wav', encoding: 'data-url' },
    body: { model: id, modalities: ['text'], messages: [{ role: 'user', content: [
      { type: 'input_audio', input_audio: { data: '$file' } }, { type: 'text', text: '$prompt' },
    ] }] }, result: { type: 'text', field: 'choices.0.message.content' } }
  if (action !== 'transcribe') throw new Error('Unsupported StepAudio action.')
  const result = { type: 'text', field: 'text' } as const
  if (id === 'step-asr') return { ...base, result, protocol: 'multipart', path: 'audio/transcriptions',
    body: { model: id, file: '$file', response_format: 'json' }, file: { format: 'wav', encoding: 'binary' } }
  return { ...base, result, path: asrPath, body: transcription(id, '$file'), file: { format: 'wav', encoding: 'base64' } }
}

export async function stepRoutes(ctx: Context, catalog: Pick<Catalog, 'info'>, flags: Visibility): Promise<Resolved[]> {
  const entries = catalog.info().providers.find(p => p.id === 'stepfun')?.installed?.media ?? []
  const result: Resolved[] = []
  for (const entry of entries) {
    const active = entry.models.filter(model => flags[mediaKey(entry.providerId, model)] === true)
    if (!active.length) continue
    for (const account of await mediaAccounts(ctx, catalog, entry.providerId)) {
      if (account.source.gateway?.owner !== 'stepfun') continue
      for (const model of active) result.push({ account, key: mediaKey(entry.providerId, model),
        rule: stepRule(account, model), stepAudio: true })
    }
  }
  return result
}
