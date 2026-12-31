import type { Model, Provider } from '../core/catalog.ts'
import { goSupplementId, originalAccountId, type AccountDirectory } from '../accounts/contracts.ts'
import { accountEnabled, isEnabled, modelKey, modelPreferenceKey, serviceAdmitted } from '../core/catalog.ts'
import { serviceFor } from '../core/thresholds.ts'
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

export interface ModelLibrary {
  groups: readonly Provider[]
  inputs: ReadonlyMap<string, readonly string[]>
  partial?: boolean
}

export function groupsFor(directory: Directory, managed: readonly Provider[], view: Snapshot,
  library?: ModelLibrary, info?: AccountDirectory): Group[] {
  const own = new Map<string, Directory['groups'][number]>(managed.map(p => [p.id, p]))
  const live = new Map(directory.groups.map(group => [group.id, group]))
  // Only the live catalog confers availability. The manager can still restore
  // the last disabled model of a provider after its public group disappears.
  // 展示清单不授予可用状态。即使整个分组已从宿主目录消失，用户仍可重新开启模型。
  for (const provider of [...library?.groups ?? [], ...directory.groups]) {
    if (!own.has(provider.id)) own.set(provider.id, provider)
  }
  return [...own.values()].map(provider => {
    const listed = new Map(live.get(provider.id)?.models.map(model => [model.id, model]))
    const service = serviceFor(provider.id, info)
    const owner = originalAccountId(provider.id, info)
    const active = accountEnabled(view.modelAccounts, provider.id, owner)
    return {
      id: provider.id,
      name: provider.name,
      models: provider.models.map(model => {
        const entry = listed.get(model.id)
        const key = modelPreferenceKey(provider.id, model.id, owner, view.models, originalAccountId(goSupplementId, info) === service)
        return {
          key, id: model.id, name: model.name, description: model.description ?? model.id,
          inputModalities: library?.inputs.get(modelKey(provider, model)) ?? model.inputModalities,
          accountEnabled: active,
          serviceHidden: !serviceAdmitted(view.selectorServices, service, model.id),
          visible: isEnabled(view.models, key),
          available: !!entry, reasoning: entry?.reasoning,
          isDefault: directory.default.provider === provider.id && directory.default.model === model.id,
        }
      }),
    }
  })
}

export const detailsPath = '/api/openvulcan/models/details'
async function readListing(action: 'inputs' | 'library', signal: AbortSignal) {
  const response = await fetch(detailsPath, {
    method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action }), signal, cache: 'no-store', redirect: 'error',
  })
  if (!response.ok) throw new Error('Cannot read model ' + action + '.')
  return response
}

export async function readInputs(signal: AbortSignal) {
  const response = await readListing('inputs', signal)
  return new Map<string, readonly string[]>(await response.json())
}

export async function readLibrary(signal: AbortSignal): Promise<ModelLibrary> {
  const response = await readListing('library', signal)
  const groups: Provider[] = await response.json()
  const inputs = new Map<string, readonly string[]>()
  for (const provider of groups) for (const model of provider.models) {
    if (model.inputModalities?.length) inputs.set(modelKey(provider, model), model.inputModalities)
  }
  return { groups, inputs, partial: response.headers.get('X-OpenVulcan-Partial') === '1' }
}

export interface ModelDetails {
  contextWindow?: number
  defaultMaxTokens?: number
  input?: readonly string[]
}
