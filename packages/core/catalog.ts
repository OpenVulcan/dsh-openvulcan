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
export function modelPreferenceKey(provider: string, model: string, owner: string) {
  return (provider === goSupplementId ? provider : owner) + '/' + model
}

// Service switches cover every account. The account and model switches belong
// to the actual credential and route, including routes supplementing an account.
// 入口开关覆盖所有账号，账号和模型开关分别按凭据归属和实际路由生效。
export function modelAdmitted(policy: ModelPolicy, provider: string, model: string, service: string, owner: string) {
  const { models, modelAccounts, selectorServices } = policy
  return serviceAdmitted(selectorServices, service, model)
    && accountEnabled(modelAccounts, provider, owner) && isEnabled(models, modelPreferenceKey(provider, model, owner))
}

// Older profiles only stored active media models. Keep them available without
// enabling newly discovered models or rewriting settings on load.
// 旧配置只有扩展开关，保留已启用项，新增能力仍需先在服务入口放行。
export function mediaAdmitted(entries: Visibility | undefined, models: Visibility, key: string) {
  return entries?.[key] ?? (models[key] === true)
}

export function activeMedia(entries: Visibility | undefined, models: Visibility): Visibility {
  return Object.fromEntries(Object.entries(models).filter(([key, on]) => on && mediaAdmitted(entries, models, key)))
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
