import type { Context } from '@deepseek-ai/cordis'
import type { Visibility } from '../core/catalog.ts'
import { tokenPlanRegion, type Catalog, type MediaEntry } from '../model-catalog/runtime.ts'
import { mediaAccounts, type Account, type Resolved } from './local.ts'
import { mediaKey } from './minimax.ts'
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

export const qwenGeneration = 'services/aigc/multimodal-generation/generation'
export const qwenSpeech = 'services/audio/tts/SpeechSynthesizer'
export const qwenRate = 24000
export const qwenVoices = ['longanhuan_v3.6', 'longanlingxin']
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
export function qwenRule(account: Target, model: Model): Rule {
  const { action, id, name } = model
  const base = { provider: account.provider, account: account.account, action, model: id, name,
    id: mediaKey(account.provider, model) + '/' + account.account, auth: 'bearer', protocol: 'json' } as const
  switch (action) {
    case 'transcribe': return { ...base, path: qwenGeneration, body: qwenTranscription(id, '$file'),
      file: { format: 'wav', encoding: 'data-url' }, result: { type: 'text', field: 'output.text' } }
    case 'speech': return { ...base, path: qwenSpeech, body: qwenSynthesis(id, '$prompt', '$option.voice', 'mp3'),
      options: { voice: qwenVoices }, result: { type: 'url', field: 'output.audio.url', format: 'mp3' } }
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
        poll: { job: 'output.task_id', path: 'tasks/{id}', state: 'output.task_status', done: 'SUCCEEDED',
          failed: ['FAILED', 'CANCELED', 'UNKNOWN'] },
        result: { type: 'url', field: 'output.video_url', format: 'mp4' } }
    }
    default: throw new Error('Unsupported Token Plan media action.')
  }
}

export async function qwenRoutes(ctx: Context, catalog: Pick<Catalog, 'info'>, flags: Visibility) {
  const routes: Resolved[] = []
  const entries = catalog.info().providers.find(p => p.id === 'qwen')?.installed?.media ?? []
  for (const entry of entries) {
    const active = entry.models.filter(model => flags[mediaKey(entry.providerId, model)] === true)
    if (!active.length) continue
    for (const account of await mediaAccounts(ctx, catalog, entry.providerId)) {
      if (!tokenPlanBase(account)) continue
      for (const model of active) routes.push({ account, key: mediaKey(entry.providerId, model),
        tokenPlan: true, rule: qwenRule(account, model) })
    }
  }
  return routes
}
