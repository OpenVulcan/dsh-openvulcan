import { meter } from '../media/meter.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-web'
import type {} from '@deepseek-ai/dsh-text-to-speech'
import type {} from '@deepseek-ai/dsh-experimental-speech-to-text'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-settings'
import type { Visibility } from '../core/catalog.ts'
import { openAIAccounts, openAIAccountKey } from '../media/openai.ts'
import { miniMaxAvailableAccounts, miniMaxCredential, miniMaxSpeech } from '../media/minimax.ts'
import { openAIRecognizer } from './openai.ts'
import { tokenPlanRegion, type Catalog, type MediaEntry } from '../model-catalog/runtime.ts'
import { tavilyAccounts, tavilyProvider } from './tavily.ts'
import { miniMaxSearch } from './search.ts'
import { mediaAccounts, apiKey, type Account } from '../media/local.ts'
import { qwenBase } from '../media/qwen.ts'
import { studioId } from '../accounts/studio.ts'
import { qwenSpeaker, qwenRecognizer } from './qwen.ts'
import { stepSpeaker, stepRecognizer } from './stepfun.ts'
import { miniMaxSpeaker } from './speech.ts'

type ExtensionModel = MediaEntry['models'][number]
type ExtensionCatalog = Pick<Catalog, 'info'>
type Service = 'web' | 'textToSpeech' | 'speechToText'

export function nativeExtensionId(provider: string, action: string, model: string, account?: string) {
  return ['openvulcan', provider, action, model, ...(account ? [account] : [])].join('/')
}

// Native capability consumers own selection. Registration never changes their current provider.
// 原生能力界面持有选择，注册扩展时不改写用户当前的供应商。
export function installNativeExtensions(ctx: Context, catalog: ExtensionCatalog, flags: () => Visibility) {
  let stopped = false
  const services = new Map<Service, Context>()
  const mounted = new Map<string, { owner: Context; title?: string; close: () => void | Promise<void> }>()
  let work = Promise.resolve()
  const selected = (providerId: string, model: ExtensionModel) =>
    flags()[providerId + '/media/' + model.action + '/' + model.id] === true &&
    catalog.info().providers.some(p => p.installed?.media?.some(m => m.providerId === providerId &&
      m.models.some(item => item.id === model.id && item.action === model.action && item.billing === model.billing)))

  async function reconcile() {
    if (stopped) return
    const wanted = new Map<string, { owner: Context; title?: string; mount(): () => void | Promise<void> }>()
    const entries = catalog.info().providers.flatMap(p => p.installed?.media ?? [])
    for (const entry of entries) {
      const qwen = entry.providerId === studioId || tokenPlanRegion(entry.providerId)
      if (entry.providerId.startsWith('stepfun-') || qwen) {
        const provider = entry.providerId
        const active = entry.models.filter(m => (m.action === 'speech' || m.action === 'transcribe') && selected(provider, m))
        if (!active.length) continue
        const speechBase = (a: Account) => qwen ? qwenBase(a)
          : a.source.gateway?.owner === 'stepfun' ? a.origin + a.basePath : undefined
        const speaker = qwen ? qwenSpeaker : stepSpeaker
        const recognizer = qwen ? qwenRecognizer : stepRecognizer
        for (const account of await mediaAccounts(ctx, catalog, provider)) {
          if (!speechBase(account)) continue
          for (const model of active) {
            const owner = services.get(model.action === 'speech' ? 'textToSpeech' : 'speechToText')
            if (!owner) continue
            const id = nativeExtensionId(provider, model.action, model.id, account.account)
            const title = [account.name, account.label, model.name].join(' · ')
            const authorize = async () => {
              const current = (await mediaAccounts(owner, catalog, provider)).find(a =>
                a.account === account.account && a.binding === account.binding)
              const base = current && speechBase(current)
              if (!current || !base) throw new Error('Speech account unavailable.')
              const key = await apiKey(owner, current)
              if (stopped || !selected(provider, model)) throw new Error('Speech model disabled.')
              return { base, key, capture:meter(owner,provider,account.account,model.id,model.action) }
            }
            wanted.set(id, { owner, title, mount: () => model.action === 'speech'
              ? owner.textToSpeech.register(speaker(id, title, model.id, authorize))
              : owner.speechToText.register(recognizer(id, title, model.id, authorize)) })
          }
        }
        continue
      }
      if (entry.providerId === 'tavily') {
        const owner = services.get('web')
        const active = entry.models.filter(model => selected(entry.providerId, model))
        if (!owner || !active.length) continue
        for (const account of await tavilyAccounts(owner, catalog)) {
          for (const model of active) {
            if (model.action !== 'search' && model.action !== 'fetch') continue
            const id = nativeExtensionId(entry.providerId, model.action, model.id, account.account)
            const title = model.name + ' · ' + account.label
            const provider = tavilyProvider(id, title, owner, catalog, account.account,
              () => selected(entry.providerId, model))
            wanted.set(id, { owner, title, mount: () => model.action === 'search'
              ? owner.web.registerSearchProvider(provider) : owner.web.registerFetchProvider(provider) })
          }
        }
        continue
      }
      if (entry.providerId === 'openai') {
        const owner = services.get('speechToText')
        const active = entry.models.filter(m => m.action === 'transcribe' && selected(entry.providerId, m))
        if (!owner || !active.length) continue
        for (const { account, label } of await openAIAccounts(owner)) {
          for (const model of active) {
            const id = nativeExtensionId(entry.providerId, model.action, model.id, account === 'openai' ? undefined : account)
            const title = ['OpenAI', ...(label === 'OpenAI' ? [] : [label]), model.name].join(' · ')
            wanted.set(id, { owner, title, mount: () => owner.speechToText.register(openAIRecognizer(model.id,
              () => openAIAccountKey(owner, account), () => selected(entry.providerId, model), fetch, { id, name: title, capture:()=>meter(owner,entry.providerId,account,model.id,model.action) })) })
          }
        }
        continue
      }
      for (const model of entry.models) {
        if (!selected(entry.providerId, model)) continue
        if (!['minimax', 'minimax-cn'].includes(entry.providerId) || !['speech', 'search'].includes(model.action)) continue
        const owner = services.get(model.action === 'search' ? 'web' : 'textToSpeech')
        if (!owner) continue
        const accounts = await miniMaxAvailableAccounts(owner, entry.providerId, model.action as 'speech' | 'search').catch(() => [])
        for (const account of accounts) {
          const id = nativeExtensionId(entry.providerId, model.action, model.id, account.account)
          const enabled = () => selected(entry.providerId, model)
          const authorize = () => miniMaxCredential(owner, entry.providerId, account.account, model.action as 'speech' | 'search')
          const name = entry.providerId + ' · ' + account.label + ' · ' + model.name
          if (model.action === 'search') {
            wanted.set(id, { owner, title: name, mount: () => owner.web.registerSearchProvider(miniMaxSearch(id, name, authorize, enabled, fetch, raw=>meter(owner,entry.providerId,account.account,model.id,model.action)(raw,{ billing:'plan' }))) })
          } else {
            wanted.set(id, { owner, mount: () => owner.textToSpeech.register(miniMaxSpeaker(id, name,
              ['female-shaonv', 'male-qn-qingse'], enabled, async (text, voiceId, signal) => {
                const auth = await authorize()
                const result = await miniMaxSpeech(auth, { model: model.id, text, voiceId, format: 'pcm', sampleRate: 32000 }, signal)
                meter(owner,entry.providerId,account.account,model.id,model.action)({ extra_info:result.usage },{ billing:auth.billing })
                return result
              })) })
          }
        }
      }
    }
    if (stopped) return
    for (const [id, item] of mounted) {
      const next = wanted.get(id)
      if (next?.owner === item.owner && next.title === item.title) continue
      mounted.delete(id)
      await item.close()
    }
    for (const [id, item] of wanted) {
      if (stopped || mounted.has(id)) continue
      mounted.set(id, { owner: item.owner, title: item.title, close: item.mount() })
    }
  }
  const refresh = () => {
    work = work.then(reconcile).catch(() => { ctx.logger.warn('Cannot refresh OpenVulcan native capability providers.') })
    return work
  }
  for (const service of ['web', 'textToSpeech', 'speechToText'] as const) {
    ctx.inject([service], child => {
      services.set(service, child)
      void refresh()
      child.effect(() => async () => {
        if (services.get(service) === child) services.delete(service)
        await refresh()
      }, 'OpenVulcan native capability')
    })
  }
  ctx.on('credentials/record-updated', () => { void refresh() })
  ctx.on('credentials/reference-updated', () => { void refresh() })
  ctx.effect(() => async () => {
    stopped = true
    await work
    const all = [...mounted.values()]
    mounted.clear()
    await Promise.allSettled(all.map(item => item.close()))
  }, 'OpenVulcan native capability providers')
  return refresh
}
