import { goSupplementId, originalAccountId } from '../accounts/contracts.ts'

export const section = 'openvulcan-models'

export interface Model {
  id: string
  name: string
  description: string
  inputModalities?: readonly string[]
}

export interface Provider {
  id: string
  name: string
  models: readonly Model[]
}

export type Visibility = Readonly<Record<string, boolean>>

export interface ModelPolicy {
  models: Visibility
  modelAccounts?: Visibility
  selectorServices?: Visibility
}

export function serviceAdmitted(services: Visibility | undefined, service: string, model: string) {
  return services?.[service] !== false && services?.[service + '/' + model] !== false
}

// Keep the user's choice when a later DSH release supplies the same model itself.
// Go already has durable per-route preferences from earlier releases.
// 模型转由新版 DSH 提供时沿用账号的开关。Go 已有独立的历史路由设置。
export function goAlternate(key: string) {
  const split = key.indexOf('/')
  const id = key.slice(0, split)
  if (id === 'opencode-go' || id === goSupplementId)
    return (id === goSupplementId ? 'opencode-go' : goSupplementId) + key.slice(split)
}

export function modelPreferenceKey(provider: string, model: string, owner: string, flags: Visibility, linkedGo = true) {
  const key = (provider === goSupplementId ? provider : owner) + '/' + model
  if (!linkedGo || owner !== 'opencode-go' || flags[key] !== undefined) return key
  const other = goAlternate(key)
  return other && flags[other] !== undefined ? other : key
}

// Service switches cover every account. The account and model switches belong
// to the actual credential and route, including routes supplementing an account.
// 入口开关覆盖所有账号，账号和模型开关分别按凭据归属和实际路由生效。
export function modelAdmitted(policy: ModelPolicy, provider: string, model: string, service: string, owner: string, linkedGo = true) {
  const { models, modelAccounts, selectorServices } = policy
  return serviceAdmitted(selectorServices, service, model)
    && accountEnabled(modelAccounts, provider, owner) && isEnabled(models, modelPreferenceKey(provider, model, owner, models, linkedGo))
}

export function modelKey(provider: Pick<Provider, 'id'>, model: Pick<Model, 'id'>) {
  return provider.id + '/' + model.id
}

export function isEnabled(flags: Visibility, key: string) {
  return flags[key] ?? true
}

// Older profiles may also have an explicit deny on the supplementary route.
// 旧配置中补充路由可能单独关闭，用户操作账号开关前保留该设置。
export function accountEnabled(flags: Visibility | undefined, id: string, owner = originalAccountId(id)) {
  return flags?.[owner] !== false && flags?.[id] !== false
}

export function enabled(provider: Provider, model: Model, flags: Visibility) {
  return isEnabled(flags, modelKey(provider, model))
}
