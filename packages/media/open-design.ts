import type { Context } from '@deepseek-ai/cordis'
import { designDirectory } from '../accounts/design-directory.ts'
import { designBase, designKey, requireDesignModel } from '../accounts/open-design.ts'
import { boundedJSON, object } from '../extensions/http.ts'
import { sources } from '../accounts/native.ts'
import { accountRecords, isolated } from '../accounts/store.ts'
import type { Visibility } from '../core/catalog.ts'
import type { Catalog, MediaEntry } from '../model-catalog/runtime.ts'
import { mediaAccountEnabled } from './access.ts'
import type { Account, Resolved } from './local.ts'
import type { Rule, Target } from './manifest.ts'
import { mediaKey } from './minimax.ts'

type Model = MediaEntry['models'][number]
export const designServices = ['open-design', 'open-design-account'] as const

// Both sign-in methods use one signed specification. Their grants and AI permissions are independent.
// 两个入口共用规格，凭据权限和 AI 勾选按入口隔离。
export async function designOffers(ctx: Context, catalog: Pick<Catalog, 'info'>, flags?: Visibility,
  index?: import('./local.ts').MediaIndex) {
  const models = catalog.info().providers.find(p => p.id === 'open-design')?.installed?.media?.find(entry => entry.providerId === 'open-design')?.models
  if (!models?.length) return []
  const services = (index?.all ?? sources(ctx, catalog)).filter(s => s.gateway?.owner === 'open-design' && s.gateway.baseURL === designBase)
  if (!services.length) return []
  const { rows } = index ?? await accountRecords(ctx.credentials, services)
  const result: { provider: string; name: string; model: Model; accounts: Account[]; key: string }[] = []
  for (const source of services) {
    const active = models.filter(m => !flags || flags[mediaKey(source.id, m)] === true)
    if (!active.length) continue
    const profiles = rows.filter(p => p.provider === source.id && p.binding === source.binding && mediaAccountEnabled(ctx, p.id))
    const targets = await Promise.all(profiles.map(async profile => {
      const { grants } = await designDirectory(ctx.credentials, profile, models)
      const account: Account = { provider: source.id, name: source.name, account: profile.id, label: profile.label,
        profile, binding: source.binding, source, origin: new URL(designBase).origin, basePath: '/v1/' }
      return { grants, account }
    }))
    for (const model of active) {
      const kind = model.action === 'image_gen' ? 'image' : 'video'
      const accounts = targets.filter(t => t.grants?.models.get(model.id) === kind).map(t => t.account)
      result.push({ provider: source.id, name: source.name, model, accounts, key: mediaKey(source.id, model) })
    }
  }
  return result
}

export function designRule(account: Target, model: Model): Rule {
  const { id, action, name, design } = model
  if (!design) throw new Error('Missing OpenDesign model specification.')
  const base = { id: mediaKey(account.provider, model) + '/' + account.account, provider: account.provider,
    account: account.account, model: id, name, action, auth: 'bearer', protocol: 'json' } as const
  if (action === 'image_gen') {
    const rule: Rule = { ...base, path: 'images/generations',
      options: { resolution: design.resolutions, aspect_ratio: design.ratios },
      body: { model: id, prompt: '$prompt', size: '$option.resolution', aspect_ratio: '$option.aspect_ratio' },
      result: { type: 'base64', field: 'data.0.b64_json', format: 'png' } }
    if (id.startsWith('gpt-image-')) {
      rule.options!.quality = ['medium', 'low', 'high']
      rule.body.quality = '$option.quality'
    }
    return rule
  }
  if (action !== 'video_gen' || !design.duration) throw new Error('Unsupported OpenDesign operation.')
  const [min, max] = design.duration
  const duration = Array.from({ length: max - min + 1 }, (_, i) => min + i)
  const magi = id === 'magi-2'
  const path = magi ? 'api/v1/media/videos/tasks' : 'api/v3/contents/generations/tasks'
  const rule: Rule = { ...base, path,
    options: { resolution: design.resolutions, duration, ratio: design.ratios },
    body: { model: id, resolution: '$option.resolution', duration: '$option.duration', ratio: '$option.ratio' },
    poll: { job: magi ? 'task_id' : 'id', path: path + '/{id}', state: 'status',
      done: 'succeeded', failed: ['failed', 'cancelled', 'canceled', 'expired'] },
    result: { type: 'binary', format: 'mp4' } }
  if (magi) rule.body.prompt = '$prompt'
  else rule.body.content = [{ type: 'text', text: '$prompt' }]
  return rule
}

export async function designRoutes(ctx: Context, catalog: Pick<Catalog, 'info'>, flags: Visibility): Promise<Resolved[]> {
  const offers = await designOffers(ctx, catalog, flags)
  return offers.flatMap(({ model, accounts, key }) => accounts.map(account => ({
    account, key, rule: designRule(account, model), design: model.design,
  })))
}

// Only report recognized provider errors. Arbitrary messages can echo prompts, keys or signed URLs.
// 仅转述已知错误，原始错误消息可能包含提示词、密钥或签名链接。
export async function designFailure(response: Response, phase: 'submission' | 'polling' | 'download'): Promise<never> {
  const data = await boundedJSON(response).catch(() => undefined)
  const code = object(data) && object(data.error) && data.error.code
  const prefix = 'OpenDesign media ' + phase + ' returned HTTP ' + response.status + '.'
  if (response.status === 429 && code === 'video_generation_concurrency_limited') {
    throw new Error(prefix + ' Video generation is busy (video_generation_concurrency_limited). ' +
      (phase === 'submission' ? 'Try again later.' : 'Do not resubmit the generation request.'))
  }
  throw new Error(prefix + (phase !== 'submission' ? ' Do not resubmit the generation request.' : ''))
}

export async function designRequest(ctx: Context, account: Account, rule: Rule) {
  const { profile, source } = account
  if (!profile || source.gateway?.owner !== 'open-design' || source.gateway.baseURL !== designBase ||
      profile.id !== rule.account || profile.provider !== rule.provider || profile.binding !== source.binding ||
      !mediaAccountEnabled(ctx, profile.id)) throw new Error('OpenDesign account unavailable.')
  const key = designKey(await isolated(ctx.credentials, profile).read(profile.id))
  if (!key) throw new Error('OpenDesign sign-in required.')
  const image = rule.action === 'image_gen'
  await requireDesignModel(key, rule.model, image ? 'image' : 'video')
  const base = image ? designBase + '/' : rule.model === 'magi-2'
    ? 'https://amr-api.open-design.ai/' : new URL(designBase).origin + '/'
  return { base, key }
}
