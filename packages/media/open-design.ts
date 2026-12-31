import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import { designBase, designGranted, designGrants, designInputs, designKey, requireDesignModel } from '../accounts/open-design.ts'
import { boundedJSON, object } from '../extensions/http.ts'
import { sources } from '../accounts/native.ts'
import { accountRecords, isolated } from '../accounts/store.ts'
import { designDirectory, designMediaModels } from '../accounts/design-directory.ts'
import type { Visibility } from '../core/catalog.ts'
import type { Catalog } from '../model-catalog/runtime.ts'
import { mediaAccountEnabled } from './access.ts'
import type { Account, Resolved } from './local.ts'
import type { Rule, Target } from './manifest.ts'
import { mediaKey } from './minimax.ts'
import { designMedia, mediaRoot, type ImageSpec } from './design-images.ts'
import { videoOptions, type VideoSpec } from './design-video.ts'
import { audioTemplate, type DesignModel as Model } from './design-audio.ts'
import { chatVideoPart, designReaders } from './design-input.ts'

export const designServices = ['open-design', 'open-design-account'] as const

// Both sign-in methods use one signed specification. Their grants and AI permissions are independent.
// 两个入口共用规格，凭据权限和 AI 勾选按入口隔离。
export async function designOffers(ctx: Context, catalog: Pick<Catalog, 'info'>, flags?: Visibility,
  index?: import('./local.ts').MediaIndex) {
  const doc = catalog.info().providers.find(p => p.id === 'open-design')?.installed
  if (!doc) return []
  const mediaModels = designMediaModels(catalog)
  const signed = new Map(doc.entries.flatMap(entry => entry.models.map(m => [m.id, m] as const)))
  const models = [...mediaModels, ...designReaders(doc)]
  const services = (index?.all ?? sources(ctx, catalog)).filter(s => s.gateway?.owner === 'open-design' && s.gateway.baseURL === designBase)
  if (!services.length) return []
  const { rows } = index ?? await accountRecords(ctx.credentials, services)
  const result: { provider: string; name: string; model: Model; accounts: Account[]; key: string
    specs: Map<string, ImageSpec>; videos: Map<string, VideoSpec> }[] = []
  for (const source of services) {
    const active = models.filter(m => !flags || flags[mediaKey(source.id, m)] === true)
    if (!active.length) continue
    const profiles = rows.filter(p => p.provider === source.id && p.binding === source.binding && mediaAccountEnabled(ctx, p.id))
    const targets = await Promise.all(profiles.map(async profile => {
      const { grants, media } = await designDirectory(ctx.credentials, profile, mediaModels)
      const account: Account = { provider: source.id, name: source.name, account: profile.id, label: profile.label,
        profile, binding: source.binding, source, origin: new URL(designBase).origin, basePath: '/v1/' }
      return { grants, account, media }
    }))
    for (const model of active) {
      const kind = model.action === 'audio_read' ? 'audio' : model.action === 'video_read' ? 'chat'
        : model.action === 'image_gen' ? 'image' : 'video'
      const specs = new Map<string, ImageSpec>()
      const videos = new Map<string, VideoSpec>()
      const accounts = targets.flatMap(t => {
        if (kind === 'chat' ? !designInputs(t.grants, signed.get(model.id)).includes('video')
          : !designGranted(t.grants, model.id, kind, signed.get(model.id))) return []
        if (kind === 'image') {
          const spec = t.media?.images.get(model.id)
          if (!spec) return []
          specs.set(t.account.account, spec)
        } else if (kind === 'video') {
          const spec = t.media?.videos.get(model.id)
          if (!spec || !videoOptions(model.generation, spec)) return []
          videos.set(t.account.account, spec)
        }
        return [t.account]
      })
      // Show chat-based readers only when at least one account grants that input.
      // 对话模型的音视频理解须有对应的账号授权才显示。
      if ((kind === 'audio' || kind === 'chat') && !accounts.length) continue
      result.push({ provider: source.id, name: source.name, model, accounts, specs, videos, key: mediaKey(source.id, model) })
    }
  }
  return result
}

export function designRule(account: Target, model: Model, spec?: ImageSpec, video?: VideoSpec): Rule {
  const { id, action, name, generation: design } = model
  const base = { id: mediaKey(account.provider, model) + '/' + account.account, provider: account.provider,
    account: account.account, model: id, name, action, auth: 'bearer', protocol: 'json' } as const
  if (action === 'audio_read' && model.audioApi) {
    const format = model.audioFormats?.[0]
    if (!format) throw new Error('Missing signed audio format.')
    return { ...base, ...audioTemplate(model.audioApi, id, format), result: { type: 'text' } }
  }
  if (action === 'video_read') {
    return { ...base, path: 'chat/completions', file: { format: 'mp4', encoding: 'data-url' },
      body: { model: id, messages: [{ role: 'user', content: [{ type: 'text', text: '$prompt' }, chatVideoPart('$file')] }] },
      result: { type: 'text', field: 'choices.0.message.content' } }
  }
  if (!design) throw new Error('Missing OpenDesign model specification.')
  if (action === 'image_gen') {
    if (!spec) throw new Error('Missing OpenDesign image profiles.')
    return { ...base, path: mediaRoot + 'images/generations',
      options: { resolution: Object.keys(spec.generations), aspect_ratio: [...new Set(Object.values(spec.generations).flat())], ...spec.options },
      body: { model: id, prompt: '$prompt', output: { resolution: '$option.resolution', aspect_ratio: '$option.aspect_ratio' } },
      poll: { job: 'task_id', path: mediaRoot + 'images/tasks/{id}', state: 'status',
        done: 'succeeded', failed: ['failed', 'cancelled', 'canceled', 'expired'] },
      result: { type: 'url', field: 'assets.0.url', format: 'png' } }
  }
  if (action !== 'video_gen' || !design.duration) throw new Error('Unsupported OpenDesign operation.')
  const options = videoOptions(design, video)
  if (!options) throw new Error('Missing OpenDesign video profiles.')
  // Cloud video tasks use the workspace key on amr-link, including polling and download.
  // 云端视频任务的提交、轮询和下载均在 amr-link 使用工作区凭据。
  const path = mediaRoot + 'videos/tasks'
  return { ...base, path, options,
    body: { model: id, prompt: '$prompt', resolution: '$option.resolution', duration: '$option.duration', ratio: '$option.ratio' },
    poll: { job: 'task_id', path: path + '/{id}', state: 'status',
      done: 'succeeded', failed: ['failed', 'cancelled', 'canceled', 'expired'] },
    result: { type: 'binary', format: 'mp4' } }
}

export async function designRoutes(ctx: Context, catalog: Pick<Catalog, 'info'>, flags: Visibility): Promise<Resolved[]> {
  const offers = await designOffers(ctx, catalog, flags)
  return offers.flatMap(({ model, accounts, key, specs, videos }) => accounts.map(account => {
    const image = specs.get(account.account)
    const video = videos.get(account.account)
    return { account, key, rule: designRule(account, model, image, video), design: model.generation, designImage: image, designVideo: video,
      designAudio: model.audioApi, designFormats: model.audioFormats, designVideoRead: model.action === 'video_read', unverified: model.unverified }
  }))
}

// Only report recognized provider errors. Arbitrary messages can echo prompts, keys or signed URLs.
// 仅转述已知错误，原始错误消息可能包含提示词、密钥或签名链接。
export async function designFailure(response: Response, phase: 'submission' | 'polling' | 'download'): Promise<never> {
  const data = await boundedJSON(response).catch(() => undefined)
  const code = object(data) && (object(data.error) ? data.error.code : data.error)
  const prefix = 'OpenDesign media ' + phase + ' returned HTTP ' + response.status + '.'
  if (code === 'upstream_error' && phase === 'submission') throw new Error(prefix + ' Upstream model error. Do not retry automatically.')
  if (response.status === 429 && (code === 'video_generation_concurrency_limited' || code === 'video_concurrency_limit_exceeded')) {
    throw new Error(prefix + ' Video generation is busy (' + code + '). ' +
      (phase === 'submission' ? 'Try again later.' : 'Do not resubmit the generation request.'))
  }
  throw new Error(prefix + (phase !== 'submission' ? ' Do not resubmit the generation request.' : ''))
}

export async function designRequest(ctx: Context, account: Account, rule: Rule, spec?: ImageSpec | VideoSpec) {
  const { profile, source } = account
  if (!profile || source.gateway?.owner !== 'open-design' || source.gateway.baseURL !== designBase ||
      profile.id !== rule.account || profile.provider !== rule.provider || profile.binding !== source.binding ||
      !mediaAccountEnabled(ctx, profile.id)) throw new Error('OpenDesign account unavailable.')
  const key = designKey(await isolated(ctx.credentials, profile).read(profile.id))
  if (!key) throw new Error('OpenDesign sign-in required.')
  const signed = source.gateway.models.find(m => m.id === rule.model)
  if (rule.action === 'video_read') {
    if (!designInputs(await designGrants(key), signed).includes('video'))
      throw new Error('OpenDesign video input unavailable for this account.')
    return { base: designBase + '/', key }
  }
  if (rule.action === 'audio_read') {
    await requireDesignModel(key, rule.model, 'audio', signed)
    return { base: designBase + '/', key }
  }
  const image = rule.action === 'image_gen'
  await requireDesignModel(key, rule.model, image ? 'image' : 'video')
  const media = await designMedia(key)
  if (!spec || !isDeepStrictEqual((image ? media?.images : media?.videos)?.get(rule.model), spec))
    throw new Error('OpenDesign media profiles changed. Refresh the account models and read media_run help again.')
  const base = new URL(designBase).origin + '/'
  return { base, key }
}
