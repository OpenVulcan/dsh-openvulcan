import type { Context } from '@deepseek-ai/cordis'
import type { Visibility } from '../core/catalog.ts'
import type { Catalog, MediaEntry } from '../model-catalog/runtime.ts'
import { object } from '../provider-chatgpt/protocol.ts'
import { mediaAccounts, type Account, type Resolved } from './local.ts'
import { mediaKey } from './minimax.ts'
import type { Rule, Target } from './manifest.ts'

export function rhythmAccount(account: Account) {
  const gateway = account.source.gateway
  return gateway?.owner === 'tokenrhythm' && gateway.id === account.provider &&
    account.origin + account.basePath === gateway.baseURL + '/'
}

export function rhythmRule(account: Target, model: MediaEntry['models'][number]): Rule {
  const { id, name, action } = model
  const base = { provider: account.provider, account: account.account, action, model: id, name,
    id: mediaKey(account.provider, model) + '/' + account.account, auth: 'bearer', protocol: 'json' } as const
  if (action === 'image_gen') return { ...base, path: 'images/generations',
    body: { model: id, prompt: '$prompt', size: '1024x1024', n: 1 },
    result: { type: 'url', field: 'data.0.url', format: 'png' } }
  if (action !== 'video_gen') throw new Error('Unsupported Token Rhythm operation.')
  const wan = id === 'wan3.0-video'
  const parameters = { resolution: '$option.resolution', duration: '$option.duration' }
  return { ...base, path: 'videos/generations',
    body: wan ? { model: id, content: [{ type: 'text', text: '$prompt' }], ...parameters, ratio: '16:9' }
      : { model: id, input: { prompt: '$prompt' }, parameters: { ...parameters, output_format: 'mp4' } },
    options: { resolution: ['720P', '480P', '1080P'], duration: [5, 10] },
    result: { type: 'url', field: 'result.url', format: 'mp4' } }
}

// The API documents result.url as the completion signal for both video families.
// 两个视频系列均以文档约定的 result.url 作为可下载标志。
export function rhythmVideoReady(value: unknown) {
  if (!object(value) || typeof value.status !== 'string' || value.status === 'failed' || value.error) {
    throw new Error('Token Rhythm video job failed.')
  }
  return object(value.result) && typeof value.result.url === 'string' && !!value.result.url
}

export async function rhythmRoutes(ctx: Context, catalog: Pick<Catalog, 'info'>, flags: Visibility) {
  const routes: Resolved[] = []
  const entries = catalog.info().providers.find(p => p.id === 'tokenrhythm')?.installed?.media ?? []
  for (const entry of entries) {
    const active = entry.models.filter(m => flags[mediaKey(entry.providerId, m)] === true)
    if (!active.length) continue
    for (const account of await mediaAccounts(ctx, catalog, entry.providerId)) {
      if (!rhythmAccount(account)) continue
      for (const model of active) routes.push({ account, key: mediaKey(entry.providerId, model),
        rule: rhythmRule(account, model), rhythmVideo: model.action === 'video_gen' || undefined })
    }
  }
  return routes
}
