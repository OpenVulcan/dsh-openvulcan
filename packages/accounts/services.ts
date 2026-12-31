import type { ServiceLimit } from './contracts.ts'
import type { Provider } from '@earendil-works/pi-ai'
import type { PiAiProviderProfile, ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import type { Catalog, ModelSpec, ModelApi, PlanPolicy } from '../model-catalog/runtime.ts'
import { resolveProfiles } from './resolver.mjs'
import { designBase, designLogin, requireDesignModel } from './open-design.ts'
import { studioId, studioPath } from './studio.ts'

// Endpoints and authentication stay in code. A signed update can change the catalog, never the credential destination.
// 地址和认证由插件固定。签名清单可以更新模型，不能更改密钥接收方。
const chat = 'openai-completions'
const messages = 'anthropic-messages'
const responses = 'openai-responses'
type Service = { owner: string; id: string; name: string; baseURL: string; apis: ModelApi[]; entry?: string }
const services: Service[] = [
  { owner: studioId, id: studioId, name: 'Model Studio API · CN', baseURL: 'https://cn-beijing.maas.aliyuncs.com' + studioPath, apis: [chat] },
  { owner: 'commandcode', id: 'commandcode', name: 'CommandCode', baseURL: 'https://api.commandcode.ai/provider/v1', apis: [chat, messages, responses] },
  { owner: 'open-design', id: 'open-design', name: 'OpenDesign API', baseURL: designBase, apis: [chat, messages, responses] },
  { owner: 'open-design', id: 'open-design-account', name: 'OpenDesign Account', entry: 'open-design',
    baseURL: designBase, apis: [chat, messages, responses] },
  { owner: 'stepfun', id: 'stepfun-cn', name: 'StepFun API · CN', baseURL: 'https://api.stepfun.com/v1', apis: [chat] },
  { owner: 'stepfun', id: 'stepfun-global', name: 'StepFun API · Global', baseURL: 'https://api.stepfun.ai/v1', apis: [chat] },
  { owner: 'stepfun', id: 'stepfun-plan-cn', name: 'Step Plan · CN', baseURL: 'https://api.stepfun.com/step_plan/v1', apis: [chat] },
  { owner: 'stepfun', id: 'stepfun-plan-global', name: 'Step Plan · Global', baseURL: 'https://api.stepfun.ai/step_plan/v1', apis: [chat] },
  { owner: 'tavily', id: 'tavily', name: 'Tavily', baseURL: 'https://api.tavily.com', apis: [] },
  { owner: 'tokenrhythm', id: 'tokenrhythm', name: 'Token Rhythm · 基元律动', baseURL: 'https://tokenrhythm.studio/v1', apis: [chat] },
]
export type Gateway = Service & { credits?: PlanPolicy['credits']; models: (ModelSpec & {
  effortOverride?: ServiceLimit['reasoningEfforts']
  forceAdaptiveThinking?: boolean
})[] }

export function gateways(catalog: Pick<Catalog, 'info'>) {
  const docs = new Map(catalog.info().providers.map(p => [p.id, p.installed]))
  return services.flatMap(service => {
    const doc = docs.get(service.owner)
    if (!doc) return []
    const entry = doc.entries.find(e => e.binding.kind === 'plugin' && e.protocol === 'pi-ai.v1' &&
      e.binding.providerId === (service.entry ?? service.id))
    if (!entry && !(service.id === 'tavily' && doc.usage?.some(u => u.providerId === service.id))) return []
    return [{ ...service, credits: doc.plans?.credits, models: entry?.models ?? [] }]
  })
}

// Keep the signed capability ceiling separate from the request budget. A catalog
// refresh can lower the ceiling without rewriting the user's saved preferences.
// 签名清单更新可降低能力上限，生效时取较小值，不改写用户配置。
export function withLimits(service: Gateway, limits: Record<string, ServiceLimit>): Gateway {
  return { ...service, models: service.models.map(model => {
    const limit = limits[service.id + '/' + model.id]
    if (!limit) return model
    const contextWindow = Math.min(limit.contextWindow ?? model.contextWindow, model.maxContextWindow)
    const maxOutputTokens = limit.maxTokens === undefined ? model.maxOutputTokens
      : Math.min(limit.maxTokens, model.maxOutputTokens ?? model.maxContextWindow)
    return { ...model, contextWindow, maxOutputTokens,
      ...(limit.reasoningEfforts !== undefined && { effortOverride: limit.reasoningEfforts }),
      ...(model.api === messages && limit.forceAdaptiveThinking !== undefined && { forceAdaptiveThinking: limit.forceAdaptiveThinking }) }
  }) }
}

function fields(m: Gateway['models'][number]) {
  const item: NonNullable<PiAiProviderProfile['models']>[number] = {
    id: m.id, name: m.name, input: m.input, contextWindow: m.contextWindow,
    reasoningEfforts: m.effortOverride ?? (m.reasoningEfforts.length ?
      Object.fromEntries(m.reasoningEfforts.map(e => [e === 'none' ? 'off' : e, e])) : false),
  }
  const thinking = m.capabilities?.thinking
  if (m.api === messages && (thinking || m.forceAdaptiveThinking !== undefined)) {
    item.compat = { forceAdaptiveThinking: m.forceAdaptiveThinking ?? (thinking === 'adaptive') }
  }
  if (m.maxOutputTokens) item.maxTokens = m.maxOutputTokens
  return item
}

// A mixed gateway owns one account and one picker entry. Compile each wire format
// separately so a new model cannot select a protocol by its spelling.
// 混合线路共用一个账号，按声明对每种协议分别编译，不根据模型名称推断协议。
export function compileGateway(service: Gateway) {
  const key = 'ov-service-' + service.id
  const dispatch = new Map<string, Provider>()
  const limits = new Map<string, number>()
  const models: ReturnType<Provider['getModels']>[number][] = []
  let first: ResolvedPiAiProviderProfile | undefined
  for (const api of service.apis) {
    const bucket = service.models.filter(m => m.api === api)
    if (!bucket.length) continue
    const baseURL = service.id === 'opencode-go'
      ? service.baseURL + (api === messages ? '/anthropic' : api === 'google-generative-ai' ? '/google/v1beta' : '/openai/v1')
      : api === messages ? service.baseURL.replace(/\/v1$/, '') : service.baseURL
    const channel = resolveProfiles({ [key]: { baseURL, api, models: bucket.map(fields) } }).get(key)
    const impl = channel?.piProvider
    if (!channel || !impl || channel.catalogError || channel.modelErrors.size) throw new Error('Invalid service protocol.')
    first ??= channel
    for (const model of impl.getModels()) {
      dispatch.set(model.id, impl)
      models.push(model)
    }
    for (const [id, max] of channel.configuredMaxTokens) {
      // A shared context/output ceiling is a capability, never an output reservation.
      // 输入输出共享窗口时，不能按整个窗口为输出预留空间。
      if (max < bucket.find(m => m.id === id)!.contextWindow) limits.set(id, max)
    }
  }
  if (!first || dispatch.size !== service.models.length) throw new Error('Unsupported service model protocol.')
  const auth = service.id === 'open-design-account' ? { oauth: designLogin } : first.piProvider!.auth
  const provider: Provider = {
    id: key, name: service.name, auth, getModels: () => models,
    stream: (model, context, options) => dispatch.get(model.id)!.stream(model, context, protect(model.api, model.id, options)),
    streamSimple: (model, context, options) => dispatch.get(model.id)!.streamSimple(model, context, protect(model.api, model.id, options)),
  }
  function protect<T extends { fetch?: typeof fetch }>(api: string, model: string, options?: T) {
    const send = options?.fetch ?? globalThis.fetch
    const scoped: typeof fetch = async (input, init) => {
      const request = new Request(input, init)
      const url = new URL(request.url)
      const root = new URL(service.baseURL)
      if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname + '/')) throw new Error('Invalid inference endpoint.')
      if (api === messages) {
        const key = request.headers.get('x-api-key')
        if (key) {
          request.headers.delete('x-api-key')
          request.headers.set('authorization', 'Bearer ' + key)
        }
      }
      if (service.owner === 'open-design') {
        const bearer = request.headers.get('authorization')
        await requireDesignModel(bearer?.startsWith('Bearer ') ? bearer.slice(7) : undefined, model, 'chat')
      }
      return send(request, { redirect: 'error' })
    }
    return Object.assign({}, options, { fetch: scoped })
  }
  return { ...first, configuredMaxTokens: limits, piProvider: provider }
}
