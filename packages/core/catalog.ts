export const section = 'openvulcan-models'

export interface Model {
  id: string
  name: string
  description: string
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

export function catalog(providers: readonly Provider[]) {
  const ids = new Set<string>()
  for (const provider of providers) {
    const models = new Set<string>()
    if (!provider.id || provider.id.includes('/') || ids.has(provider.id)) {
      throw new Error('Invalid or duplicate provider route: ' + provider.id)
    }
    ids.add(provider.id)
    for (const { id } of provider.models) {
      if (!id || models.has(id)) throw new Error('Invalid or duplicate model: ' + id)
      models.add(id)
    }
  }
  return providers
}
