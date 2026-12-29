import type { Context } from '@deepseek-ai/cordis'
import type { Visibility } from '../core/catalog.ts'
import { tokenPlanRegion, type Catalog, type MediaEntry } from '../model-catalog/runtime.ts'
import { mediaAccounts, type Account, type Resolved } from './local.ts'
import { mediaKey } from './minimax.ts'
import { studioId, studioOrigin, studioPath } from '../accounts/studio.ts'
import type { Rule, Target } from './manifest.ts'

// Token Plan uses a separate regional DashScope API. Never redirect a custom profile's key.
// 百炼套餐媒体使用分区专用域名，仅允许对应原生入口的官方地址使用同一凭据。
const endpoints = {
  cn: ['https://token-plan.maas.qianwenaiapi.com', 'https://token-plan.cn-beijing.maas.aliyuncs.com'],
  global: ['https://token-plan.maas.qwencloudapi.com', 'https://token-plan.ap-southeast-1.maas.aliyuncs.com'],
} as const

export function tokenPlanBase(account: Account) {
  const region = tokenPlanRegion(account.provider)
  if (!region || account.provider !== account.source.id || !account.source.tokenPlan ||
    account.origin !== endpoints[region][0] || account.basePath !== '/compatible-mode/v1/') return
  return endpoints[region][1] + '/api/v1/'
}

export function qwenBase(account: Account) {
  if (account.provider !== studioId) return tokenPlanBase(account)
  if (account.source.gateway?.owner !== studioId || account.source.id !== studioId ||
    account.basePath !== studioPath + '/' || !account.profile || account.profile.id !== account.account ||
    account.profile.provider !== studioId || account.origin !== studioOrigin(account.profile.workspaceId)) return
  return account.origin + '/api/v1/'
}

export const qwenGeneration = 'services/aigc/multimodal-generation/generation'
export const qwenSpeech = 'services/audio/tts/SpeechSynthesizer'
export const qwenRate = 24000
export const qwenVoices = ['longanhuan_v3.6', 'longanlingxin']
export function voicesFor(model: string) {
  return model.startsWith('qwen-audio-3.1-tts-')
    ? ['longanhuan_v3.1', 'longanlingxin_v3.1', 'longanfengyue_v3.1', 'xunanchuan_v3.1'] : qwenVoices
}
export const qwenSeconds = 300
export const qwenCharacters = 500

export function qwenTranscription(model: string, data: string, language = 'auto') {
  return { model, input: { messages: [{ role: 'user', content: [{ type: 'input_audio', input_audio: { data } }] }] },
    parameters: { format: 'wav', ...(language === 'auto' ? {} : { language_hints: [language] }) } }
}

export function qwenSynthesis(model: string, text: string, voice: string, format: 'mp3' | 'pcm') {
  return { model, input: { text, voice, format, sample_rate: qwenRate } }
}

type Model = MediaEntry['models'][number]
const poll = { job: 'output.task_id', path: 'tasks/{id}', state: 'output.task_status', done: 'SUCCEEDED',
  failed: ['FAILED', 'CANCELED', 'UNKNOWN'] }
export function qwenRule(account: Target, model: Model): Rule {
  const { action, id, name } = model
  const base = { provider: account.provider, account: account.account, action, model: id, name,
    id: mediaKey(account.provider, model) + '/' + account.account, auth: 'bearer', protocol: 'json' } as const
  switch (action) {
    case 'transcribe': return { ...base, path: qwenGeneration, body: qwenTranscription(id, '$file'),
      file: { format: 'wav', encoding: 'data-url' }, result: { type: 'text', field: 'output.text' } }
    case 'speech': return { ...base, path: qwenSpeech, body: qwenSynthesis(id, '$prompt', '$option.voice', 'mp3'),
      options: { voice: voicesFor(id) }, result: { type: 'url', field: 'output.audio.url', format: 'mp3' } }
    case 'audio_read': return { ...base, path: qwenGeneration, file: { format: 'wav', encoding: 'data-url' },
      body: { model: id, input: { messages: [{ role: 'user', content: [
        { type: 'text', text: '$prompt' }, { type: 'input_audio', input_audio: { data: '$file', format: 'wav' } },
      ] }] }, parameters: { incremental_output: false } },
      result: { type: 'text', field: 'output.choices.0.message.content.0.text' } }
    case 'audio_gen': return { ...base, path: qwenSpeech,
      body: { model: id, input: { text_prompt: '$prompt', format: 'mp3' } },
      result: { type: 'url', field: 'output.audio.url', format: 'mp3' } }
    case 'music_gen': return { ...base, path: 'services/aigc/music-generation/music-synthesis', poll,
      body: { model: id, input: { prompt: '$prompt' } },
      result: { type: 'url', field: 'output.audio_url', format: 'mp3' } }
    case 'model_3d': return { ...base, path: 'services/aigc/video-generation/3d-generation', poll,
      body: { model: id, input: { prompt: '$prompt' }, parameters: { texture_quality: 'standard' } },
      result: { type: 'url', field: 'output.results.0.model_url', format: 'glb' } }
    case 'image_gen': return { ...base, path: qwenGeneration,
      body: { model: id, input: { messages: [{ role: 'user', content: [{ text: '$prompt' }] }] },
        parameters: { size: '$option.size' } },
      options: { size: ['1024*1024', '1280*720', '720*1280'] },
      result: { type: 'url', field: 'output.choices.0.message.content.0.image', format: 'png' } }
    case 'video_gen': {
      const frame = id === 'happyhorse-1.1-i2v'
      const type = frame ? 'first_frame' : id === 'happyhorse-1.1-r2v' ? 'reference_image' : undefined
      return { ...base, path: 'services/aigc/video-generation/video-synthesis',
        ...(type ? { file: { format: 'png', encoding: 'data-url' } as const } : {}),
        body: { model: id, input: { prompt: '$prompt', ...(type ? { media: [{ type, url: '$file' }] } : {}) },
          parameters: { resolution: '$option.resolution', duration: '$option.duration',
            ...(frame ? {} : { ratio: '$option.ratio' }) } },
        options: { resolution: ['720P', '1080P'], duration: [5, 10], ...(frame ? {} : { ratio: ['16:9', '9:16', '1:1'] }) },
        poll,
        result: { type: 'url', field: 'output.video_url', format: 'mp4' } }
    }
    default: throw new Error('Unsupported DashScope media action.')
  }
}

export async function qwenRoutes(ctx: Context, catalog: Pick<Catalog, 'info'>, flags: Visibility) {
  const routes: Resolved[] = []
  const entries = catalog.info().providers.flatMap(p =>
    (p.id === 'qwen' || p.id === studioId) ? p.installed?.media ?? [] : [])
  for (const entry of entries) {
    const active = entry.models.filter(model => flags[mediaKey(entry.providerId, model)] === true)
    if (!active.length) continue
    for (const account of await mediaAccounts(ctx, catalog, entry.providerId)) {
      if (!qwenBase(account)) continue
      for (const model of active) routes.push({ account, key: mediaKey(entry.providerId, model),
        dashScope: true, rule: qwenRule(account, model) })
    }
  }
  return routes
}
