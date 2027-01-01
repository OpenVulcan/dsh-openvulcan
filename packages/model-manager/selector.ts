import { serviceFor, type Thresholds } from '../core/thresholds.ts'
import { modelAdmitted, type Visibility } from '../core/catalog.ts'
import { goSupplementId, originalAccountId, unboundAccount, type AccountDirectory } from '../accounts/contracts.ts'
import type { Directory } from '../harness/directory.ts'

type Catalog = Directory & { routableProviders: readonly string[] }
type State = { value: Catalog | null }
interface Observable<T> {
  getSnapshot(): T
  subscribe(fn: () => void): () => void
}
export interface PickerCatalog extends Observable<State> { set?(state: State): void }
export type Preferences = Observable<{ status: string; value?: Thresholds & { compactThreshold?: number; reasoningDefaults?: Readonly<Record<string, string>>; models: Visibility; selectorServices?: Visibility; modelAccounts?: Visibility } }>

export type PickerAccounts = Observable<AccountDirectory | null | undefined>

export function pickerCatalog(source: Catalog, flags: Visibility, accounts?: AccountDirectory | null, enabledAccounts?: Visibility, services?: Visibility): Catalog {
  const groups = pickerGroups(source.groups, flags, accounts, enabledAccounts, services)
  if (groups === source.groups) return source
  const ids = new Set(groups.map(group => group.id))
  return { ...source, groups, routableProviders: source.routableProviders.filter(id => ids.has(id)) }
}

// Both pickers start from live routes. Settings also lists hidden models for
// management, so never feed that unfiltered list directly to a model chooser.
// 两个选择框都从实时路由筛选，设置页保留的隐藏模型不能直接作为候选。
export function pickerGroups(live: Directory['groups'], flags: Visibility,
  accounts?: AccountDirectory | null, enabledAccounts?: Visibility, services?: Visibility): Directory['groups'] {
  const sources = new Map(accounts?.sources.map(s => [s.id, s]))
  const unavailable = new Set(accounts?.accounts.filter(a => !a.ready || a.blocked).map(a => a.id))
  const policy = { models: flags, modelAccounts: enabledAccounts, selectorServices: services }
  let changed = false
  const groups = live.flatMap(group => {
    const service = serviceFor(group.id, accounts)
    const accountId = originalAccountId(group.id, accounts)
    const route = sources.get(accountId)
    const linked = accountId !== group.id
    if (!group.models.length || unboundAccount(group.id, accounts) || unavailable.has(group.id) ||
      (linked && route?.hasProfile === false)) {
      changed = true
      return []
    }
    const original = linked ? live.find(g => g.id === accountId) : undefined
    const models = group.models.filter(model => !original?.models.some(m => m.id === model.id)
      && modelAdmitted(policy, group.id, model.id, service, accountId, originalAccountId(goSupplementId, accounts) === service))
    const provider = (group.name === group.id || accountId !== group.id) && route?.name ? route.name : group.name
    const name = route?.originalLabel ? provider + ' · ' + route.originalLabel : provider
    if (name === group.name && models.length === group.models.length) return [group]
    changed = true
    return models.length ? [{ ...group, name, models }] : []
  })
  return changed ? groups : live
}

// The host publishes the eligible routes. Apply display names and guard stale
// snapshots while the host catalog reloads after a settings or account change.
// 宿主发布可选路由。客户端补上显示名，并在目录刷新期间拦住旧快照。
export function bindSelector(store: PickerCatalog, preferences: Preferences, accounts?: PickerAccounts) {
  if (!store.set) throw new Error('Harness model selection does not expose a writable snapshot.')
  let source: Catalog | null = null
  let published: Catalog | null = null
  let flags: Visibility = {}
  let enabledAccounts: Visibility | undefined
  let services: Visibility | undefined
  let directory: AccountDirectory | null | undefined
  function sync() {
    const state = store.getSnapshot()
    if (state.value !== published) source = state.value
    const form = preferences.getSnapshot()
    const next = form.status === 'ready' ? form.value?.models ?? {} : flags
    const active = form.status === 'ready' ? form.value?.modelAccounts : enabledAccounts
    const available = form.status === 'ready' ? form.value?.selectorServices : services
    const info = accounts?.getSnapshot()
    if (published === state.value && next === flags && active === enabledAccounts && available === services && directory === info) return
    directory = info
    flags = next
    services = available
    enabledAccounts = active
    published = source && pickerCatalog(source, flags, directory, enabledAccounts, services)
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
