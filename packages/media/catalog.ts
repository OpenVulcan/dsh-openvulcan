import { imagePrices, imageRate } from './cost.ts'
import { generationInfo, type Generation } from './design-plans.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Visibility } from '../core/catalog.ts'
import type { Catalog, ImageModel, Provider } from '../model-catalog/runtime.ts'
import { openAIAccounts } from './openai.ts'
import type { Operation } from './manifest.ts'
import { aiSelected, type MediaDefaults } from './selection.ts'
import { gateways } from '../accounts/services.ts'
import type { MediaProgress } from '../model-catalog/media-stream.ts'
import { localRoutes, mediaAccounts, mediaIndex, type Resolved } from './local.ts'
import { tavilyAccounts } from '../extensions/tavily.ts'
import { mediaKey, mediaSpecs, miniMaxOffers } from './minimax.ts'
import { qwenBase } from './qwen.ts'
import { studioId } from '../accounts/studio.ts'
import { designOffers, designServices } from './open-design.ts'
import { designReaders } from './design-input.ts'
import { allowsFirstFrame, videoOptions } from './design-video.ts'
import { mediaAccountChoice } from './access.ts'
import { rhythmAccount } from './tokenrhythm.ts'
import { builtinProviders } from '@earendil-works/pi-ai/providers/all'

export interface MediaModel extends ImageModel {
  pricing?: ReturnType<typeof imageRate>
  accounts?: { account: string; label: string }[]
  key: string
  operation?: Operation
  unavailable?: boolean
  unverified?: boolean
  inputFormats?: readonly string[]
  local?: { id: string; label: string; usdPerCall?: number; edit: boolean }
  billing?: 'plan' | 'api' | 'both'
  generation?: Generation
  designOffer?: boolean
}
export interface MediaProvider {
  id: string
  name: string
  models: MediaModel[]
}

// The official adapter accepts only signed OpenAI candidates.
// 官方适配器仅接受签名清单中的 OpenAI 模型。
export function imageModels(provider: Provider | undefined, enabled: Visibility | 'manage'): MediaModel[] {
  const images = provider?.images
  if (!images || provider.provider !== 'openai') return []
  return images.models.flatMap(model => {
    const key = provider.provider + '/images/' + model.id
    if (enabled !== 'manage' && enabled[key] !== true) return []
    return [{ ...model, key }]
  })
}

// Derive the allowlist from the current signed generation. Account checks still run at call time.
// 当前签名清单决定支持范围，实际调用仍需校验账号。
export function catalogMedia(catalog: Pick<Catalog, 'info'>, excluded: Visibility | 'native' = {}, aiDefaults?: MediaDefaults): Visibility {
  const allowed: Record<string, boolean> = {}
  const add = (key: string, action: Operation) => {
    if (excluded === 'native' || aiSelected(key, action, excluded, aiDefaults)) allowed[key] = true
  }
  for (const { installed } of catalog.info().providers) {
    for (const model of imageModels(installed, 'manage')) add(model.key, 'image_gen')
    if (installed?.provider === 'open-design' && excluded !== 'native') {
      for (const model of designReaders(installed)) {
        for (const id of designServices) add(mediaKey(id, model), model.action)
      }
    }
    for (const route of installed?.media ?? []) {
      const entries = installed?.provider === 'open-design' ? designServices : [route.providerId]
      for (const id of entries) for (const model of route.models) add(mediaKey(id, model), model.action)
    }
  }
  return allowed
}

export async function mediaProviders(ctx: Context, catalog: Pick<Catalog, 'provider' | 'info'>, support = false,
  local: Resolved[] | 'configured' = [], progress?: MediaProgress): Promise<MediaProvider[]> {
  progress?.('mediaLoadAccounts')
  const index = await mediaIndex(ctx, catalog)
  progress?.('mediaLoadModels')
  const result: MediaProvider[] = []
  function add(id: string, name: string, model: MediaModel, ready: boolean) {
    if (!ready && !support) return
    let provider = result.find(p => p.id === id)
    if (!provider) result.push(provider = { id, name, models: [] })
    provider.models.push(ready ? model : { ...model, unavailable: true })
  }
  const empty = { actions: [], quality: [], formats: [], maxImages: 0, mask: false, markup: false }
  const openai = catalog.provider('openai')
  if (openai?.provider === 'openai') {
    const accounts = await openAIAccounts(ctx, index)
    const ready = accounts.length > 0
    const prices = imagePrices(ctx)
    for (const model of imageModels(openai, 'manage')) add('openai', openai.name,
      { ...model, accounts, pricing:imageRate(model.id,prices) }, ready)
    for (const model of mediaSpecs(openai, 'openai', 'manage')) {
      add('openai', openai.name, { ...empty, ...model, accounts, key: mediaKey('openai', model), operation: model.action }, ready)
    }
  }
  const mini = catalog.provider('minimax')
  for (const { providerId: id } of mini?.media ?? []) {
    const specs = mediaSpecs(mini, id, 'manage')
    for (const { model, accounts, billing } of await miniMaxOffers(ctx, id, specs, index)) {
      add(id, id === 'minimax' ? 'MiniMax International' : 'MiniMax China',
        { ...empty, ...model, generation: generationInfo(mini, model), billing, accounts, key: mediaKey(id, model), operation: model.action }, accounts.length > 0)
    }
  }
  const qwen = catalog.provider('qwen')
  if (qwen?.provider === 'qwen' && qwen.media?.length) {
    const services = builtinProviders()
    for (const entry of qwen.media) {
      const service = services.find(s => s.id === entry.providerId)
      if (!service) continue
      const accounts = (await mediaAccounts(ctx, catalog, entry.providerId, index)).filter(qwenBase)
        .map(({ account, label }) => ({ account, label }))
      for (const model of entry.models) add(entry.providerId, service.name,
        { ...empty, ...model, generation: generationInfo(qwen, model), accounts, key: mediaKey(entry.providerId, model), operation: model.action }, accounts.length > 0)
    }
  }
  const services = gateways(catalog)
  for (const owner of ['stepfun', 'tokenrhythm', studioId]) {
    const doc = catalog.provider(owner)
    if (doc?.provider !== owner) continue
    for (const entry of doc.media ?? []) {
      const service = services.find(s => s.owner === owner && s.id === entry.providerId)
      if (!service) continue
      const accounts = (await mediaAccounts(ctx, catalog, service.id, index)).filter(a =>
        owner === 'tokenrhythm' ? rhythmAccount(a) : owner === studioId ? qwenBase(a) : a.source.gateway?.owner === owner)
        .map(({ account, label }) => ({ account, label }))
      for (const model of entry.models) add(service.id, service.name,
        { ...empty, ...model, generation: generationInfo(doc, model), accounts, key: mediaKey(service.id, model), operation: model.action }, accounts.length > 0)
    }
  }
  for (const { provider, name, key, model, accounts, specs, videos } of await designOffers(ctx, catalog, undefined, index)) {
    const selected = mediaAccountChoice(ctx, key)
    const images = selected ? [specs.get(selected)].filter(s => !!s) : [...specs.values()]
    const video = selected ? [videos.get(selected)].filter(s => !!s) : [...videos.values()]
    const options = video.map(v => videoOptions(model.generation, v)!)
    const durations = options.flatMap(o => o.duration)
    const resolutions = [...new Set(images.flatMap(s => Object.keys(s.generations)))].sort((a,b) => parseFloat(a)-parseFloat(b))
    add(provider, name, { ...empty, ...model, key, operation: model.action, designOffer: !!model.generation?.limits,
      ...(model.audioApi || model.action === 'video_read'
        ? { inputFormats: model.audioApi ? model.audioFormats : ['mp4'], billing: undefined } : {}),
      ...(resolutions.length && { generation: { ...model.generation!, resolutions } }),
      ...(options.length && { generation: { ...model.generation!, resolutions: [...new Set(options.flatMap(o => o.resolution))],
        duration: [Math.min(...durations), Math.max(...durations)] as [number, number] } }),
      ...(video.some(v => allowsFirstFrame(model.generation, v)) && { inputFormats: ['png','jpg'] }),
      ...(images.some(s => s.edits) && { actions: ['edit'], maxImages: 1 }),
      accounts: accounts.map(({ account, label }) => ({ account, label })) }, accounts.length > 0)
  }
  const tavily = catalog.provider('tavily')
  if (tavily?.provider === 'tavily' && tavily.media?.length) {
    const ready = (await tavilyAccounts(ctx, catalog, index)).length > 0
    for (const route of tavily.media) {
      for (const model of route.models) add(route.providerId, tavily.name,
        { ...empty, ...model, key: mediaKey(route.providerId, model), operation: model.action }, ready)
    }
  }
  progress?.('mediaLoadLocal')
  const routes = local === 'configured' ? await localRoutes(ctx, catalog, index) : local
  for (const { rule, key, account } of routes) {
    add(rule.provider, account?.name ?? rule.provider, { ...empty, key, id: rule.model, name: rule.name,
      operation: rule.action, billing: 'api', local: { id: rule.id, label: account?.label ?? rule.account,
        usdPerCall: rule.usdPerCall, edit: !!rule.file && rule.action === 'image_gen' } }, !!account)
  }
  return result
}
