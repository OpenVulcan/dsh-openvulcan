import { originalScope, usagePath, type Quota } from '../accounts/contracts.ts'
import type { NativeRemote } from '../harness/native.ts'
import type { UsageSpec } from '../model-catalog/runtime.ts'

interface Snapshot { pending?: boolean; data?: Quota; error?: 'usageFailed' | 'usageAuth'; next?: number }
const empty: Snapshot = {}

// One ledger per client lifetime. A response cannot replace a new credential's
// snapshot even if cancellation reaches the connection after the server replies.
// 同一客户端的设置和会话共用请求。凭据发生变化后，迟到的响应不能覆盖新账号的快照。
export class UsageStore {
  private rows = new Map<string, { state: Snapshot; controller?: AbortController; namespace?: string }>()
  private listeners = new Set<() => void>()
  private revision = 0
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  generation = () => this.revision
  snapshot = (key: string) => this.rows.get(key)?.state ?? empty
  private notify() { for (const listener of this.listeners) listener() }
  attach(remote: NativeRemote) {
    const clear = (namespace?: string) => {
      for (const [key, row] of this.rows) {
        if (namespace !== undefined && namespace !== row.namespace) continue
        row.controller?.abort()
        this.rows.delete(key)
      }
      this.revision++
      this.notify()
    }
    const off = [
      remote.$on('credentials/record-updated', (key?: string) => {
        if (typeof key !== 'string' || !key.startsWith(originalScope + '/')) clear()
      }),
      remote.$on('credentials/reference-updated', () => clear()),
      remote.$on('settings/document-updated', ns => {
        if ([...this.rows.values()].some(row => row.namespace === ns)) clear(ns)
      }),
      remote.$on('llm/adapters-updated', () => { this.revision++; this.notify() }),
      remote.$on('llm/models-updated', () => { this.revision++; this.notify() }),
    ]
    return () => { off.forEach(stop => stop()); this.listeners.clear(); clear() }
  }
  async load(key: string, id: string, spec: UsageSpec, namespace?: string, force = false) {
    const old = this.snapshot(key)
    if (old.pending || (!force && old.next && old.next > Date.now())) return
    const controller = new AbortController()
    this.rows.set(key, { state: { pending: true, data: old.data }, controller, namespace })
    this.notify()
    let state: Snapshot
    try {
      const response = await fetch(usagePath, { method: 'POST', redirect: 'error', cache: 'no-store',
        headers: { 'X-OpenVulcan': '1', 'X-OpenVulcan-Account': id }, signal: controller.signal })
      state = response.ok ? { data: await response.json() as Quota }
        : { error: response.status === 401 ? 'usageAuth' : 'usageFailed' }
    } catch { state = { error: 'usageFailed' } }
    if (controller.signal.aborted) return
    const next = Date.now() + spec.refreshSeconds * 1000
    this.rows.set(key, { state: { ...state, next }, namespace })
    this.notify()
  }
}

export function windowFor(data: Quota, spec: UsageSpec, model: string) {
  if (spec.bar === 'balance') return
  const windows = spec.bucket && spec.bar !== 'model'
    ? data.windows.filter(w => w.name === spec.bucket) : data.windows
  if (spec.bar === 'model') {
    const matches = windows.filter(w => w.name.toLowerCase() === model.toLowerCase())
    const group = matches.length ? matches : windows.filter(w => w.name === spec.bucket)
    return tightest(group)
  }
  if (spec.bar === 'tightest') return tightest(windows)
  return windows[0]
}

function tightest(windows: Quota['windows']) {
  const active = windows.filter(w => w.available !== false)
  return active.filter(w => w.remaining !== undefined)
    .sort((a, b) => a.remaining! - b.remaining!)[0] ?? active[0] ?? windows[0]
}
