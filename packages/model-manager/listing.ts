import { readLibrary, type DirectoryRemote, type ModelLibrary } from '../harness/directory.ts'

type Listing = [Awaited<ReturnType<DirectoryRemote['models']['catalog']>>, ModelLibrary]

// Share only directory metadata within the current client. Never cache settings,
// credential state, login challenges or account forms across page mounts.
// 同一客户端只复用目录元数据，跨页不保留配置、凭据状态、授权挑战或账号表单。
export class ModelListing {
  private cached?: Promise<Listing>
  private listeners = new Set<(modelsChanged: boolean) => void>()

  attach(remote: DirectoryRemote) {
    const invalidate = (modelsChanged = false) => {
      this.cached = undefined
      for (const listener of this.listeners) listener(modelsChanged)
    }
    const off = [
      remote.$on('settings/document-updated', ns => {
        if (ns !== 'ui-settings-general' && ns !== 'locale') invalidate()
      }),
      remote.$on('llm/adapters-updated', () => invalidate()),
      remote.$on('llm/models-updated', () => invalidate(true)),
      remote.$on('credentials/record-updated', () => invalidate()),
      remote.$on('credentials/reference-updated', () => invalidate()),
    ]
    return () => {
      for (const dispose of off) dispose()
      this.listeners.clear()
      this.cached = undefined
    }
  }

  subscribe(listener: (modelsChanged: boolean) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  read(remote: DirectoryRemote, signal: AbortSignal, reuse: boolean) {
    // A page visit is not a refresh. Only configuration events and an explicit reload invalidate a complete listing.
    // 页面重开不触发刷新。完整清单只因配置变化或主动刷新失效。
    if (reuse && this.cached) return this.cached
    const result: Promise<Listing> = Promise.all([
      (async () => remote.models.catalog())(), readLibrary(signal),
    ])
    this.cached = result
    const discard = () => {
      if (this.cached === result) this.cached = undefined
    }
    void result.then(([catalog, library]) => {
      if (!catalog.ok || catalog.value.failures.length || library.partial) discard()
    }, discard)
    return result
  }
}
