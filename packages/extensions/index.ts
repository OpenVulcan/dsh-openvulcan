import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-web'
import type {} from '@deepseek-ai/dsh-text-to-speech'
import type {} from '@deepseek-ai/dsh-experimental-speech-to-text'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Visibility } from '../core/catalog.ts'
import { hasOpenAIKey, openAIKey } from '../media/access.ts'
import { miniMaxAvailableAccounts, miniMaxCredential, miniMaxSpeech } from '../media/minimax.ts'
import { openAIRecognizer } from './openai.ts'
import { miniMaxSearch } from './search.ts'
import { miniMaxSpeaker } from './speech.ts'

interface ExtensionModel { id: string; name: string; action: string; billing: string }
interface NativeMedia { providerId: string; models: readonly ExtensionModel[] }
interface ExtensionCatalog {
  info(): { providers: readonly { installed?: { media?: readonly NativeMedia[] } }[] }
}
type Service = 'web' | 'textToSpeech' | 'speechToText'

export function nativeExtensionId(provider: string, action: string, model: string, account?: string) {
  return ['openvulcan', provider, action, model, ...(account ? [account] : [])].join('/')
}

// Native capability consumers own selection. Registration never changes their current provider.
// 原生能力界面持有选择，注册扩展时不改写用户当前的供应商。
export function installNativeExtensions(ctx: Context, catalog: ExtensionCatalog, flags: () => Visibility) {
  let stopped = false
  const services = new Map<Service, Context>()
  const mounted = new Map<string, { owner: Context; close: () => void | Promise<void> }>()
  let work = Promise.resolve()
  const selected = (providerId: string, model: ExtensionModel) =>
    flags()[providerId + '/media/' + model.action + '/' + model.id] === true &&
    catalog.info().providers.some(p => p.installed?.media?.some(m => m.providerId === providerId &&
      m.models.some(item => item.id === model.id && item.action === model.action && item.billing === model.billing)))

  async function reconcile() {
    if (stopped) return
    const wanted = new Map<string, { owner: Context; mount(): () => void | Promise<void> }>()
    const entries = catalog.info().providers.flatMap(p => p.installed?.media ?? [])
    for (const entry of entries) {
      for (const model of entry.models) {
        if (!selected(entry.providerId, model)) continue
        if (entry.providerId === 'openai' && model.action === 'transcribe') {
          const owner = services.get('speechToText')
          if (!owner || !await hasOpenAIKey(owner)) continue
          const id = nativeExtensionId(entry.providerId, model.action, model.id)
          wanted.set(id, { owner, mount: () => owner.speechToText.register(openAIRecognizer(model.id,
            () => openAIKey(owner), () => selected(entry.providerId, model))) })
          continue
        }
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
            wanted.set(id, { owner, mount: () => owner.web.registerSearchProvider(miniMaxSearch(id, name, authorize, enabled)) })
          } else {
            wanted.set(id, { owner, mount: () => owner.textToSpeech.register(miniMaxSpeaker(id, name,
              ['female-shaonv', 'male-qn-qingse'], enabled, async (text, voiceId, signal) =>
                miniMaxSpeech(await authorize(), { model: model.id, text, voiceId, format: 'pcm', sampleRate: 32000 }, signal))) })
          }
        }
      }
    }
    if (stopped) return
    for (const [id, item] of mounted) {
      if (wanted.get(id)?.owner === item.owner) continue
      mounted.delete(id)
      await item.close()
    }
    for (const [id, item] of wanted) {
      if (stopped || mounted.has(id)) continue
      mounted.set(id, { owner: item.owner, close: item.mount() })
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
  ctx.on('loader/volatile-update', () => { void refresh() })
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
