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

export function modelKey(provider: Pick<Provider, 'id'>, model: Pick<Model, 'id'>) {
  return provider.id + '/' + model.id
}

export function isEnabled(flags: Visibility, key: string) {
  return flags[key] ?? true
}

export function enabled(provider: Provider, model: Model, flags: Visibility) {
  return isEnabled(flags, modelKey(provider, model))
}
