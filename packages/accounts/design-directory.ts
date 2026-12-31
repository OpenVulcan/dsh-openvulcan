import { generationInfo } from '../media/design-plans.ts'
import type { Catalog } from '../model-catalog/runtime.ts'
import { designMedia, restoreDesignMedia } from '../media/design-images.ts'
import { object } from '../provider-chatgpt/protocol.ts'
import { accountListing, type Profile } from './store.ts'
import { designGrants, designKey, restoreDesign, serializeDesign } from './open-design.ts'

export function designMediaModels(catalog: Pick<Catalog, 'info'>) {
  const doc = catalog.info().providers.find(p => p.id === 'open-design')?.installed
  const models = doc?.media?.find(entry => entry.providerId === 'open-design')?.models ?? []
  return models.map(model => ({ ...model, generation: generationInfo(doc, model) }))
}

// This is the account's recorded list, distinct from the request-time authorization check.
// 账号展示目录独立于调用时的授权检查。只有首次配置、升级或人工刷新才向网关读取。
export async function designDirectory(store: Parameters<typeof accountListing>[0], row: Profile,
  mediaModels: ReturnType<typeof designMediaModels>, refresh = false) {
  const snapshot = await accountListing(store, row)
  const key = designKey(snapshot.auth)
  if (!key) return {}
  const recorded = (listing: unknown) => ({
    grants: restoreDesign(listing), media: object(listing) ? restoreDesignMedia(listing.media) : undefined,
  })
  const saved = recorded(snapshot.listing)
  if (!refresh && snapshot.listing !== undefined) return { ...saved, failed: !saved.grants }
  const grants = await designGrants(key, refresh)
  const hasMedia = grants && mediaModels.some(m => m.generation &&
    grants.models.get(m.id) === (m.action === 'image_gen' ? 'image' : 'video'))
  const fresh = hasMedia ? await designMedia(key, refresh) : undefined
  const media = fresh ?? saved.media
  if (grants || snapshot.listing === undefined) {
    try {
      await snapshot.save(grants ? { ...serializeDesign(grants), ...(hasMedia && media && {
        media: { images: [...media.images], videos: [...media.videos] },
      }) } : null)
    } catch {
      // Concurrent initial reads may have already committed this same account.
      // 首次并发读取可能已由另一请求完成写入，只接受当前账号的记录。
      const latest = await accountListing(store, row)
      if (designKey(latest.auth) !== key || latest.listing === undefined) throw new Error('Cannot save model directory.')
      return { ...recorded(latest.listing), failed: true }
    }
  }
  return { grants: grants ?? saved.grants, media, failed: !grants || (hasMedia && !fresh) }
}
