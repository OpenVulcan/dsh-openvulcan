import manifest from '../package.json' with { type: 'json' }

type Bundle = {
  name: string; installed: boolean; enabled: boolean; version?: string; update?: 'registry' | 'git'; error?: unknown
}
type Version = { version: string; bundle: boolean; deprecated?: string; prerelease: boolean; incompatible?: unknown }
type Check = { phase: 'checking' } | {
  phase: 'done'; checkedAt: number
  list: { status: 'refused' } | { status: 'listed'; installed: string; versions: readonly Version[] }
}
interface Snapshot {
  status: string
  packages: readonly Bundle[]
  versions: Readonly<Record<string, Check | undefined>>
  update: { packageName: string; phase: string } | null
}
interface PluginManagerFace {
  hooks: { pluginManager: { getSnapshot(): Snapshot; subscribe(listener: () => void): () => void } }
  ensure(): void
  checkVersions(name: string): void
}
export interface UpdateContext {
  slots: { entriesOfSlot(name: 'main'): readonly { options: { key?: string }; inject?(): Partial<PluginManagerFace> }[] }
  pluginNavigation: { openBundle(name: string): void }
  remoteAccess: { whenAccess(endpoint: 'pluginManager/listVersions', setup: () => () => void): () => void }
}
export type Update = { version: string; open(): void }
export type WatchUpdates = (notify: (update?: Update) => void) => () => void

const names = [manifest.name, '@openvulcan/' + manifest.name]
const hour = 60 * 60_000

// The installed package owns the update. A local tarball and a Git checkout have
// no registry update action. Match DSH's updateCandidate on its newest-first list.
// 只跟随已安装包的更新入口。按宿主顺序筛选可更新的稳定版，排除本地包和 Git 安装。
export function updateTarget(state: Snapshot) {
  if (state.status !== 'ready') return
  const pkg = names.map(name => state.packages.find(p => p.name === name && p.installed && p.enabled &&
    p.version === manifest.version && p.update === 'registry' && !p.error)).find(Boolean)
  if (!pkg || (state.update?.packageName === pkg.name && state.update.phase === 'running')) return
  const check = state.versions[pkg.name]
  if (check?.phase === 'checking') return
  if (!check) return { name: pkg.name, due: 0 }
  const { list } = check
  if (list.status === 'listed' && list.installed !== pkg.version) return
  const version = list.status === 'listed' ? list.versions.find(v =>
    v.bundle && v.incompatible === undefined && v.deprecated === undefined && !v.prerelease)?.version : undefined
  return { name: pkg.name, version, due: check.checkedAt + (list.status === 'listed' ? 24 : 1) * hour }
}

// Reuse the installed tab's store and in-flight checks so the badge, manual
// refresh and the native Update button always refer to the same registry result.
// 共用「我的」的查询和缓存，确保提示、手动刷新和宿主更新按钮指向同一结果。
export function watchUpdates(ctx: UpdateContext, notify: (update?: Update) => void) {
  return ctx.remoteAccess.whenAccess('pluginManager/listVersions', () => {
    const page = ctx.slots.entriesOfSlot('main').find(entry => entry.options.key === 'plugins')?.inject?.()
    const store = page?.hooks?.pluginManager
    const { checkVersions, ensure } = page ?? {}
    if (!store || !checkVersions || !ensure) return () => {}
    let timer: number | undefined
    let current: string | undefined
    const refresh = () => {
      window.clearTimeout(timer)
      const state = store.getSnapshot()
      const target = updateTarget(state)
      const key = target?.version && target.name + '@' + target.version
      if (key !== current) {
        current = key
        notify(target?.version ? { version: target.version, open: () => ctx.pluginNavigation.openBundle(target.name) } : undefined)
      }
      if (document.hidden) return
      if (state.status === 'idle') return ensure()
      if (!target) return
      const delay = target.due - Date.now()
      if (delay > 0) timer = window.setTimeout(refresh, delay)
      else checkVersions(target.name)
    }
    const off = store.subscribe(refresh)
    document.addEventListener('visibilitychange', refresh)
    timer = window.setTimeout(refresh, 3000)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', refresh)
      off()
      notify()
    }
  })
}
