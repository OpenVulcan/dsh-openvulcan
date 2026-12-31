import type { WebProviderList } from '@deepseek-ai/dsh-web/types'
import type { ModelRemote } from '../harness/providers.ts'

// DSH exposes a single registry for search and fetch, with an explicit change event.
// 网页搜索与抓取共用宿主注册表，只有注册表变化才需要重读。
export class WebDirectory {
  private remote?: ModelRemote
  private version = 0
  private pending = false
  private current?: WebProviderList | null
  private listeners = new Set<() => void>()
  snapshot = () => this.current
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    void this.load()
    return () => { this.listeners.delete(listener) }
  }
  private emit() { for (const listener of this.listeners) listener() }
  attach(remote: ModelRemote) {
    this.remote = remote
    const stop = remote.$on('web/providers-changed', this.refresh)
    this.refresh()
    return () => {
      stop()
      this.remote = undefined
      this.refresh()
    }
  }
  refresh = () => {
    this.version++
    this.pending = false
    this.current = undefined
    this.emit()
    void this.load()
  }
  private async load() {
    if (!this.remote || !this.listeners.size || this.pending || this.current !== undefined) return
    this.pending = true
    const version = this.version
    let value: WebProviderList | null = null
    try {
      const result = await this.remote.web.listProviders()
      if (result.ok) value = result.value
    } catch { /* Expose a retry without discarding the media directory. */ }
    if (version !== this.version) return
    this.pending = false
    this.current = value
    this.emit()
  }
}
