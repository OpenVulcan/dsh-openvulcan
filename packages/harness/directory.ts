import type { Model, Provider } from '../core/catalog.ts'
import { isEnabled, modelKey } from '../core/catalog.ts'
import type { Remote, Snapshot } from './settings.ts'

export interface NativeModel {
  id: string
  name: string
  description?: string
  reasoning?: { efforts: readonly { id: string; name: string }[]; defaultEffort?: string }
}

export interface Directory {
  groups: readonly { id: string; name: string; models: readonly NativeModel[] }[]
  failures: readonly { id: string; name: string; message: string }[]
  default: { provider: string; model: string; reasoningEffort?: string }
}

type Invalidation = 'llm/models-updated' | 'llm/adapters-updated' | 'credentials/record-updated' | 'credentials/reference-updated'

export type DirectoryRemote = Remote & {
  models: { catalog(): Promise<{ ok: true; value: Directory } | { ok: false; error: { message: string } }> }
  $on(event: Invalidation, listener: () => void): () => void
}

export interface LibraryRow extends Model {
  key: string
  managed: boolean
  visible: boolean
  available: boolean
  isDefault: boolean
  reasoning?: NativeModel['reasoning']
}

export interface Group extends Provider {
  models: LibraryRow[]
}

export function groupsFor(directory: Directory, managed: readonly Provider[], view: Snapshot): Group[] {
  const own = new Map(managed.map(p => [p.id, p]))
  const live = new Map(directory.groups.map(group => [group.id, group]))
  const others = directory.groups.filter(group => !own.has(group.id))
  return [...managed, ...others].map(provider => {
    const local = own.has(provider.id)
    const listed = new Map(live.get(provider.id)?.models.map(model => [model.id, model]))
    return {
      id: provider.id,
      name: provider.name,
      models: provider.models.map(model => {
        const entry = listed.get(model.id)
        const key = modelKey(provider, model)
        return {
          key, id: model.id, name: model.name, description: model.description ?? model.id,
          managed: local, visible: !local || isEnabled(view.models, key),
          available: !!entry, reasoning: entry?.reasoning,
          isDefault: directory.default.provider === provider.id && directory.default.model === model.id,
        }
      }),
    }
  })
}

export function filterGroups(groups: Group[], search: string, providerId: string) {
  const query = search.trim().toLowerCase()
  const matches = (item: { id: string; name: string }) =>
    [item.name, item.id].some(text => text.toLowerCase().includes(query))
  return groups.filter(group => !providerId || group.id === providerId).flatMap(group => {
    if (!query || matches(group)) return [group]
    const models = group.models.filter(model => matches(model) || model.key.toLowerCase().includes(query))
    return models.length ? [{ ...group, models }] : []
  })
}

export const detailsPath = '/api/openvulcan/models/details'
export interface ModelDetails {
  contextWindow?: number
  defaultMaxTokens?: number
  input?: readonly string[]
}
