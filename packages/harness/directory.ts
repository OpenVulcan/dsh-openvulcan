import type { Model, Provider } from '../core/catalog.ts'
import { originalAccountId, type AccountDirectory } from '../accounts/contracts.ts'
import { accountEnabled, isEnabled, modelKey } from '../core/catalog.ts'
import type { Remote, Snapshot } from './settings.ts'

export interface NativeModel {
  id: string
  name: string
  description?: string
  inputModalities?: readonly string[]
  reasoning?: { efforts: readonly { id: string; name: string }[]; defaultEffort?: string }
}

export interface Directory {
  groups: readonly { id: string; name: string; models: readonly NativeModel[] }[]
  failures: readonly { id: string; name: string; message: string }[]
  default: { provider: string; model: string; reasoningEffort?: string }
  auxiliaryAutomatic?: 'primary' | { provider: string; model: string } | null
}

type Invalidation = 'llm/models-updated' | 'llm/adapters-updated' | 'credentials/record-updated' | 'credentials/reference-updated'

export type DirectoryRemote = Remote & {
  models: { catalog(): Promise<{ ok: true; value: Directory } | { ok: false; error: { message: string } }> }
  $on(event: Invalidation, listener: () => void): () => void
}

export interface LibraryRow extends Model {
  key: string
  routeProvider?: string
  accountEnabled?: boolean
  serviceHidden?: boolean
  visible: boolean
  available: boolean
  isDefault: boolean
  reasoning?: NativeModel['reasoning']
}

export interface Group extends Provider {
  models: LibraryRow[]
}

export function groupsFor(directory: Directory, managed: readonly Provider[], view: Snapshot,
  inputs: ReadonlyMap<string, readonly string[]> = new Map(), info?: AccountDirectory): Group[] {
  const own = new Map(managed.map(p => [p.id, p]))
  const live = new Map(directory.groups.map(group => [group.id, group]))
  const others = directory.groups.filter(group => !own.has(group.id))
  return [...managed, ...others].map(provider => {
    const listed = new Map(live.get(provider.id)?.models.map(model => [model.id, model]))
    const active = accountEnabled(view.modelAccounts, provider.id, originalAccountId(provider.id, info))
    return {
      id: provider.id,
      name: provider.name,
      models: provider.models.map(model => {
        const entry = listed.get(model.id)
        const key = modelKey(provider, model)
        return {
          key, id: model.id, name: model.name, description: model.description ?? model.id,
          inputModalities: inputs.get(key) ?? model.inputModalities,
          accountEnabled: active,
          visible: isEnabled(view.models, key),
          available: !!entry, reasoning: entry?.reasoning,
          isDefault: directory.default.provider === provider.id && directory.default.model === model.id,
        }
      }),
    }
  })
}

export const detailsPath = '/api/openvulcan/models/details'
export async function readInputs(signal: AbortSignal) {
  const response = await fetch(detailsPath, {
    method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'inputs' }), signal, cache: 'no-store', redirect: 'error',
  })
  if (!response.ok) throw new Error('Cannot read model inputs.')
  return new Map<string, readonly string[]>(await response.json())
}

export interface ModelDetails {
  contextWindow?: number
  defaultMaxTokens?: number
  input?: readonly string[]
}
