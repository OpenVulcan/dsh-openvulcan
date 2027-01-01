import { join } from 'node:path'
import type { Metadata } from './repository.ts'

export type Watch = (
  file: string,
  changed: (error?: Error) => void,
  signal: AbortSignal,
) => Promise<() => Promise<void>>
export type Checkout = Metadata & { remotes: { name: string; urls: string[] }[] }
const settleMs = 250

// Limit the rate of completed batches while bounding how long continuous
// writes can postpone the next update. No timer runs on a clean checkout.
// 短时写入先合并，持续写入也不会无限推迟。没有变化时不定时查询。
export class RefreshGate {
  private timer?: NodeJS.Timeout
  private first?: number
  private last = -Infinity
  private due = Infinity
  constructor(
    private interval: () => number,
    private flush: () => void,
  ) {}
  schedule() {
    const now = performance.now()
    this.first ??= now
    const due = Math.max(this.last + this.interval(), Math.min(now + settleMs, this.first + 4 * settleMs))
    if (this.due === due) return
    this.due = due
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.now(), Math.ceil(due - now))
    this.timer.unref()
  }
  adjust() {
    if (this.first !== undefined) this.schedule()
  }
  cancel() {
    clearTimeout(this.timer)
    this.first = undefined
    this.due = Infinity
  }
  now() {
    this.cancel()
    this.last = performance.now()
    this.flush()
  }
}
const keepMs = 60_000
const maxIdle = 16

// A warm checkout remains reusable across the short interval with no panel
// subscribers during a session switch. A missed watch never becomes a permanent hit.
// 会话切换期间保留短期缓存。监听失效后不能一直返回旧值。
class Slot {
  readonly stop = new AbortController()
  readonly subscribers = new Set<() => void>()
  private stale = true
  private pending?: Promise<Checkout | undefined>
  private snapshot?: Checkout
  readonly gate: RefreshGate
  private observers: (() => Promise<void>)[] = []
  private reliable = false
  private renewed = 0
  touched = Date.now()
  constructor(
    private watch: Watch,
    interval: () => number,
  ) {
    this.gate = new RefreshGate(interval, () => {
      this.stale = true
      for (const fn of this.subscribers) fn()
    })
  }
  private async observe(value: Checkout) {
    const old = this.observers.splice(0)
    await Promise.allSettled(old.map((stop) => stop()))
    this.reliable = true
    const files = [join(value.gitDir, 'HEAD'), join(value.commonDir, 'config'), join(value.commonDir, 'packed-refs')]
    if (value.branch) files.push(join(value.commonDir, 'refs', 'heads', value.branch))
    await Promise.all(
      files.map(async (file) => {
        try {
          const close = await this.watch(
            file,
            (error) => {
              if (error) this.reliable = false
              this.invalidate()
            },
            this.stop.signal,
          )
          if (this.stop.signal.aborted) await close()
          else this.observers.push(close)
        } catch {
          this.reliable = false
        }
      }),
    )
  }
  reload() {
    this.stale = true
  }
  invalidate = () => {
    if (!this.stop.signal.aborted) this.gate.schedule()
  }
  async read(load: (signal: AbortSignal) => Promise<Checkout | undefined>) {
    this.touched = Date.now()
    if (this.pending) return this.pending
    if (!this.stale && (this.reliable || this.touched - this.renewed < 3000)) return this.snapshot
    this.stale = false
    this.pending = (async () => {
      try {
        const result = await load(this.stop.signal)
        this.stop.signal.throwIfAborted()
        if (
          result &&
          (!this.reliable || result.branch !== this.snapshot?.branch || result.gitDir !== this.snapshot?.gitDir)
        )
          await this.observe(result)
        if (!result) this.reliable = false
        this.snapshot = result
        this.renewed = Date.now()
        return result
      } catch (error) {
        this.stale = true
        throw error
      } finally {
        this.pending = undefined
      }
    })()
    return this.pending
  }
  get commonDir() {
    return this.snapshot?.commonDir
  }
  async dispose() {
    this.stop.abort()
    this.gate.cancel()
    this.subscribers.clear()
    await Promise.allSettled([this.pending, ...this.observers.map((close) => close())])
  }
}

export class CheckoutCache {
  private slots = new Map<string, Slot>()
  private watching = new Map<unknown, { slot: Slot; listener: () => void }>()
  private gc?: NodeJS.Timeout
  private disposed = false
  constructor(
    private watch: Watch,
    private interval = () => 0,
  ) {}
  adjust() {
    for (const slot of this.slots.values()) slot.gate.adjust()
  }
  async read(
    key: string,
    load: (signal: AbortSignal) => Promise<Checkout | undefined>,
    signal: AbortSignal,
    owner?: object,
    listener?: () => void,
  ) {
    signal.throwIfAborted()
    if (this.disposed) throw Error('closed')
    let slot = this.slots.get(key)
    if (!slot) {
      slot = new Slot(this.watch, this.interval)
      this.slots.set(key, slot)
    }
    if (owner && listener) {
      this.release(owner)
      slot.subscribers.add(listener)
      this.watching.set(owner, { slot, listener })
    }
    this.schedule()
    const result = await slot.read(load)
    signal.throwIfAborted()
    return result
  }
  release(owner: object) {
    const prev = this.watching.get(owner)
    if (!prev) return
    prev.slot.subscribers.delete(prev.listener)
    prev.slot.touched = Date.now()
    this.watching.delete(owner)
    this.schedule()
  }
  private schedule() {
    if (this.gc || this.disposed) return
    this.gc = setTimeout(() => {
      this.gc = undefined
      const idle = [...this.slots].filter(([, s]) => !s.subscribers.size).sort((a, b) => b[1].touched - a[1].touched)
      idle.forEach(([key, s], index) => {
        if (index >= maxIdle || Date.now() - s.touched >= keepMs) {
          this.slots.delete(key)
          void s.dispose()
        } else this.schedule()
      })
    }, keepMs)
    this.gc.unref()
  }
  refresh(owner: object) {
    this.watching.get(owner)?.slot.reload()
  }
  invalidate(commonDir: string) {
    for (const slot of this.slots.values()) if (slot.commonDir === commonDir) slot.gate.now()
  }
  async dispose() {
    this.disposed = true
    clearTimeout(this.gc)
    await Promise.allSettled([...this.slots.values()].map((s) => s.dispose()))
    this.slots.clear()
    this.watching.clear()
  }
}

// Keep only completed, short-lived lookups. A request cancelled by one session
// must never abort a second session's independent probe or cache its failure.
// 仅复用已完成的短时查询，避免切换会话时共用取消信号。
export class RecentLookups<T> {
  private results = new Map<string, { value: T; expires: number }>()
  private generation = 0
  constructor(private ageMs: number) {}
  clear() {
    this.generation++
    this.results.clear()
  }
  async read(key: string, signal: AbortSignal, load: () => Promise<T>, reusable: (value: T) => boolean) {
    signal.throwIfAborted()
    const now = Date.now()
    const previous = this.results.get(key)
    if (previous && previous.expires > now) return previous.value
    const generation = this.generation
    const value = await load()
    signal.throwIfAborted()
    if (generation === this.generation && reusable(value)) {
      this.results.delete(key)
      if (this.results.size >= maxIdle) this.results.delete(this.results.keys().next().value!)
      this.results.set(key, { value, expires: Date.now() + this.ageMs })
    }
    return value
  }
}
