import { isEnabled, modelKey, type Visibility } from '../core/catalog.ts'
import type { AccountDirectory } from '../accounts/contracts.ts'
import type { Directory } from '../harness/directory.ts'

type Catalog = Directory & { routableProviders: readonly string[] }
type State = { value: Catalog | null }
interface Observable<T> {
  getSnapshot(): T
  subscribe(fn: () => void): () => void
}
export interface PickerCatalog extends Observable<State> { set?(state: State): void }
export type Preferences = Observable<{ status: string; value?: { models: Visibility; modelAccounts?: Visibility } }>

export type PickerAccounts = Observable<AccountDirectory | null | undefined>

export function pickerCatalog(source: Catalog, flags: Visibility, accounts?: AccountDirectory | null, enabledAccounts?: Visibility): Catalog {
  const sources = new Map(accounts?.sources.map(s => [s.id, s]))
  let changed = false
  const groups = source.groups.flatMap(group => {
    if (enabledAccounts && !isEnabled(enabledAccounts, group.id)) {
      changed = true
      return []
    }
    const models = group.models.filter(model => isEnabled(flags, modelKey(group, model)))
    const route = sources.get(group.id)
    const provider = group.name === group.id && route?.name ? route.name : group.name
    const name = route?.originalLabel ? provider + ' · ' + route.originalLabel : provider
    if (name === group.name && models.length === group.models.length) return [group]
    changed = true
    return models.length ? [{ ...group, name, models }] : []
  })
  if (!changed) return source
  const ids = new Set(groups.map(group => group.id))
  return { ...source, groups, routableProviders: source.routableProviders.filter(id => ids.has(id)) }
}

// RC.1 exposes the shared SnapshotStore as an observable. Keep its original value
// separate so settings, refreshes and disposal never lose a hidden native model.
// RC.1 的会话菜单和 /model 共用目录。保留当代完整快照，恢复时不触碰宿主配置或会话选择。
export function bindSelector(store: PickerCatalog, preferences: Preferences, accounts?: PickerAccounts) {
  if (!store.set) throw new Error('Harness model selection does not expose a writable snapshot.')
  let source: Catalog | null = null
  let published: Catalog | null = null
  let flags: Visibility = {}
  let enabledAccounts: Visibility | undefined
  let directory: AccountDirectory | null | undefined
  function sync() {
    const state = store.getSnapshot()
    if (state.value !== published) source = state.value
    const form = preferences.getSnapshot()
    const next = form.status === 'ready' ? form.value?.models ?? {} : flags
    const active = form.status === 'ready' ? form.value?.modelAccounts : enabledAccounts
    const info = accounts?.getSnapshot()
    if (published === state.value && next === flags && active === enabledAccounts && directory === info) return
    directory = info
    flags = next
    enabledAccounts = active
    published = source && pickerCatalog(source, flags, directory, enabledAccounts)
    if (published !== state.value) store.set!({ ...state, value: published })
  }
  const offCatalog = store.subscribe(() => { if (store.getSnapshot().value !== published) sync() })
  const offPreferences = preferences.subscribe(sync)
  const offAccounts = accounts?.subscribe(sync)
  sync()
  return () => {
    offCatalog()
    offPreferences()
    offAccounts?.()
    const state = store.getSnapshot()
    if (state.value === published && state.value !== source) store.set!({ ...state, value: source })
  }
}
