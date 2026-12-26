import type { Context } from '@deepseek-ai/cordis'
import type { Visibility } from '../core/catalog.ts'
import type { Catalog, ImageModel, ImagePrice, Provider } from '../model-catalog/runtime.ts'
import { hasOpenAIKey } from './access.ts'

export interface MediaModel extends ImageModel {
  key: string
  pricing?: ImagePrice
}
export interface MediaProvider {
  id: string
  name: string
  models: MediaModel[]
}

// The signed provider defines the available candidates. Preferences can only narrow that set.
// 签名清单决定候选范围，用户偏好只能缩小它，不能添加新的目标。
export function imageModels(provider: Provider | undefined, enabled: Visibility | 'manage'): MediaModel[] {
  const images = provider?.images
  if (!images || provider.provider !== 'openai') return []
  return images.models.flatMap(model => {
    const key = provider.provider + '/images/' + model.id
    if (enabled !== 'manage' && enabled[key] !== true) return []
    return [{ ...model, key, pricing: model.price ? images.prices?.[model.price] : undefined }]
  })
}

// Only the settings page may enumerate disabled candidates. Never return credentials.
// 管理页才需要列出尚未启用的候选项，不向页面返回任何凭据。
export async function mediaProviders(ctx: Context, catalog: Pick<Catalog, 'provider'>): Promise<MediaProvider[]> {
  const provider = catalog.provider('openai')
  if (!provider?.images?.models.length || !await hasOpenAIKey(ctx)) return []
  return [{ id: provider.provider, name: provider.name, models: imageModels(provider, 'manage') }]
}
