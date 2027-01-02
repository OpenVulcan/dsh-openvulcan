import type { AccountDirectory } from '../accounts/contracts.ts'
import { groupsFor, type Directory } from '../harness/directory.ts'
import { readProfiles, type ModelRemote } from '../harness/providers.ts'
import { readSettings } from '../harness/settings.ts'
import { brandsFor, configuredGroups } from '../model-manager/brands.ts'
import { detectionEntries, detectionInputs, type Entry } from './client.ts'

export const directoryTasks = ['loadCatalog', 'loadAccounts', 'loadProfiles'] as const
type Task = typeof directoryTasks[number]
export interface DirectoryState {
  entries?: Entry[]
  waiting: readonly Task[]
  started?: number
  error?: 'unavailable' | 'timedOut'
}

// Cache only selectable routes within one client lifetime, never credentials or the settings document.
// 只在当前客户端生命周期内保留可选路由，不缓存凭据和配置文档。
export function detectionDirectory(remote: ModelRemote, accounts: () => Promise<AccountDirectory>,
  current: () => Directory | null, inputs = detectionInputs) {
  const listeners = new Set<() => void>()
  let state: DirectoryState = { waiting: directoryTasks }
  let revision = 0
  let active = false
  let dirty = true
  let timer: ReturnType<typeof setTimeout> | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  const publish = (next: DirectoryState) => {
    state = next
    for (const fn of listeners) fn()
  }
  function load() {
    if (active || !dirty || !listeners.size) return
    clearTimeout(timer)
    timer = undefined
    active = true
    dirty = false
    const token = ++revision
    const finish = (next: DirectoryState) => {
      if (revision !== token) return
      clearTimeout(timeout)
      active = false
      publish(next)
    }
    const task = async <T>(name: Task, read: () => Promise<T>) => {
      const value = await read()
      if (revision === token && active) {
        publish({ ...state, waiting: state.waiting.filter(t => t !== name) })
      }
      return value
    }
    publish({ entries: state.entries, started: performance.now(), waiting: directoryTasks })
    timeout = setTimeout(() => {
      if (revision !== token) return
      revision++
      active = false
      publish({ waiting: state.waiting, error: 'timedOut' })
    }, 30_000)
    void Promise.all([
      task('loadCatalog', async () => {
        // Only the first visit can use the host picker. An explicit refresh always queries DSH.
        // 首访优先复用宿主模型选择器。主动刷新或配置变更后向 DSH 重新查询。
        const ready = token === 1 && current()
        let catalog: Directory
        if (ready && ready.groups.length) catalog = ready
        else {
          const response = await remote.models.catalog()
          if (!response.ok) throw new Error('Catalog unavailable')
          catalog = response.value
        }
        if (!catalog.groups.some(g => g.models.some(m => !m.inputModalities))) return { catalog }
        const capabilities = await inputs().catch(() => undefined)
        return { catalog, library: capabilities && { inputs: capabilities, groups: [] } }
      }),
      task('loadAccounts', () => accounts().catch(() => undefined)),
      task('loadProfiles', async () => {
        const settings = await readSettings(remote)
        return { settings, profiles: await readProfiles(remote, settings.namespaces) }
      }),
    ]).then(([{ catalog, library }, info, { settings, profiles }]) => {
      if (revision !== token) return
      const groups = configuredGroups(groupsFor(catalog, [], settings, library, info), profiles, true)
      const entries = detectionEntries(brandsFor(groups, info, ''), '', settings.reasoningDefaults, catalog.default)
      // A missing account plugin still permits DSH routes, but never freeze a partial read across visits.
      // 账号插件不可用时仍可使用 DSH 路由，下次进入再读取完整目录。
      if (!info || catalog.failures.length) dirty = true
      finish({ entries, waiting: [] })
    }).catch(() => finish({ waiting: state.waiting, error: 'unavailable' }))
  }
  function invalidate() {
    if (revision === 0 && !listeners.size) return
    revision++
    active = false
    dirty = true
    clearTimeout(timer)
    clearTimeout(timeout)
    if (listeners.size) {
      timer = setTimeout(load, 80)
      publish({ entries: state.entries, started: performance.now(), waiting: directoryTasks })
    } else state = { waiting: directoryTasks }
  }
  return {
    snapshot: () => state,
    subscribe(fn: () => void) {
      listeners.add(fn)
      if (state.error && !active) dirty = true
      load()
      return () => { listeners.delete(fn) }
    },
    refresh() {
      if (active) return
      invalidate()
      load()
    },
    attach() {
      const off = [
        remote.$on('settings/document-updated', ns => {
          if (ns !== 'locale' && ns !== 'ui-settings-general') invalidate()
        }),
        remote.$on('llm/models-updated', invalidate),
        remote.$on('llm/adapters-updated', invalidate),
        remote.$on('credentials/record-updated', invalidate),
        remote.$on('credentials/reference-updated', invalidate),
      ]
      return () => {
        for (const stop of off) stop()
        listeners.clear()
        invalidate()
      }
    },
  }
}
export type DetectionDirectory = ReturnType<typeof detectionDirectory>
