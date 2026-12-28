import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-llm'
import { originalAccountId } from '../accounts/contracts.ts'
import { isMiniMax } from '../accounts/minimax.ts'
import { miniMaxSubscription } from '../media/minimax.ts'
import { accountEnabled, modelAdmitted, type ModelPolicy } from '../core/catalog.ts'

type Runtime = Pick<Context['llm'], 'listModels'>

// DSH registers adapters by provider. listModels is the publication boundary for
// models.catalog, isModelInCatalog, ACP and native tools. RC.1 has no registration
// hook for individual models. Decorate only this instance and retain the original
// validated listing for the manager, never a second copy of provider credentials.
// DSH 按供应商注册适配器，各插件通过 listModels 获取模型。仅在当前宿主实例
// 上控制发布，管理器保留原始校验过的清单，不复制凭据或改写宿主设置。
export function publishModels(runtime: Runtime, policy: () => ModelPolicy, serviceFor: (id: string) => string,
  subscription?: (service: string, owner: string) => Promise<boolean>) {
  const descriptor = Object.getOwnPropertyDescriptor(runtime, 'listModels')
  const list = runtime.listModels
  let active = true
  // pi-ai still returns M3 on native routes. Apply the subscription retirement
  // before the manager and DSH split their lists, keeping pay-as-you-go and M3.1.
  // 原生目录仍有 M3，按账号过滤订阅下线项，保留按量 API 和 M3.1。
  async function library(provider: string) {
    const service = serviceFor(provider)
    const models = await list.call(runtime, provider)
    if (!active || !subscription || !isMiniMax(service) || !models.some(model => model.id === 'MiniMax-M3')) return models
    const owner = originalAccountId(provider) === service ? service : provider
    return await subscription(service, owner) ? models.filter(model => model.id !== 'MiniMax-M3') : models
  }
  async function listModels(this: Runtime, provider: string) {
    if (!active) return list.call(this, provider)
    const service = serviceFor(provider)
    const owner = originalAccountId(provider) === service ? service : provider
    const before = policy()
    if (before.selectorServices?.[service] === false || !accountEnabled(before.modelAccounts, provider, owner)) return []
    const models = await library(provider)
    if (!active) return models
    if (service !== serviceFor(provider)) return []
    const current = policy()
    return models.filter(model => modelAdmitted(current, provider, model.id, service, owner))
  }
  Object.defineProperty(runtime, 'listModels', { configurable: true, writable: true, value: listModels })
  return {
    library,
    dispose() {
      active = false
      if (Object.getOwnPropertyDescriptor(runtime, 'listModels')?.value !== listModels) return
      if (descriptor) Object.defineProperty(runtime, 'listModels', descriptor)
      else Reflect.deleteProperty(runtime, 'listModels')
    },
  }
}

export function installPublication(ctx: Context, serviceFor: (id: string) => string) {
  const control = ctx.openvulcanControl
  const policy = () => ({
    models: control.models.get(), modelAccounts: control.modelAccounts.get(),
    selectorServices: control.selectorServices.get(),
  })
  let accounts: Context | undefined
  ctx.inject(['credentials', 'settings'], child => {
    accounts = child
    child.effect(() => () => { if (accounts === child) accounts = undefined }, 'MiniMax account discovery')
  })
  const publication = publishModels(ctx.llm, policy, serviceFor, async (service, owner) =>
    accounts ? miniMaxSubscription(accounts, service, owner) : false)
  // A batch may add or remove entire provider groups. Invalidate all consumers
  // together, including native plugins that only observe adapter changes.
  // 批量操作可能增删整个供应商分组。一次通知所有目录消费者，包括只监听适配器的原生插件。
  const invalidate = () => ctx.emit('llm/adapters-updated')
  ctx.effect(() => () => {
    publication.dispose()
    invalidate()
  }, 'OpenVulcan model publication')
  ctx.on('openvulcan/models-updated', invalidate)
  invalidate()
  return publication.library
}
