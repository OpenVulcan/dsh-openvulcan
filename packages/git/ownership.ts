import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { official, type Phase } from './contracts.ts'

type Result = { application: string }
type Event = {
  id: string
  phase: 'started' | 'settled' | 'unknown'
  reason: string
  stage: string
  target: string | null
  enabled?: boolean
  application?: string
}
interface Manager {
  listBundles(arg: { names: string[] }): Promise<{ enabled: boolean; official: boolean }[]>
  setBundleEnabled(name: string, enabled: boolean): Promise<Result>
  setPluginEnabled(id: string, enabled: boolean): Promise<Result>
}
interface Host {
  get(name: 'hmr'): { runExclusive<T>(fn: () => Promise<T>): Promise<T> } | undefined
  get(name: 'pluginManager'): Manager | undefined
  get(name: 'profileContext'): { dir: string } | undefined
  get(name: 'appReady'): { onReady(fn: () => void): () => void } | undefined
  on(name: 'plugin-manager/operation', fn: (event: Event) => void): () => void
}
export interface Runtime {
  prepare(): Promise<void>
  occupied(): boolean
  mount(): Promise<void>
  stop(): Promise<void>
}

// Only a user disable operation restores the prior selection. Cordis also
// disposes components on shutdown, upgrades and dependency changes.
// 关闭组件与重启都会触发 dispose。只在用户明确关闭时恢复原来的选择。
export class Ownership {
  phase: Phase = 'waiting'
  private closed = false
  private yielding = false
  private restoring = false
  private tail = Promise.resolve()
  private readonly marker: string
  constructor(
    dir: string,
    private manager: Manager,
    private runtime: Runtime,
    private id: string,
    private report: (e: unknown) => void,
  ) {
    this.marker = join(dir, '.openvulcan-restore-forge')
  }
  private enqueue(task: () => Promise<void>) {
    this.tail = this.tail.then(task).catch((e) => {
      this.phase = 'error'
      this.report(e)
    })
    return this.tail
  }
  private async officialState() {
    const [bundle] = await this.manager.listBundles({ names: [official] })
    if (!bundle?.official) throw Error('Unsupported DSH Forge bundle')
    return bundle.enabled
  }
  private async restore() {
    if (!existsSync(this.marker)) return
    if (!(await this.officialState())) {
      this.restoring = true
      const result = await this.manager.setBundleEnabled(official, true).finally(() => {
        this.restoring = false
      })
      if (!['applied', 'restart-required'].includes(result.application)) throw Error('Could not restore DSH Forge')
    }
    rmSync(this.marker, { force: true })
  }
  start = () =>
    this.enqueue(async () => {
      if (this.closed || this.yielding || this.phase === 'active') return
      this.phase = 'loading'
      try {
        await this.runtime.prepare()
      } catch (error) {
        this.phase = 'unsupported'
        this.report(error)
        await this.restore()
        return
      }
      try {
        const enabled = await this.officialState()
        if (this.closed || this.yielding) return
        if (enabled) {
          if (!existsSync(this.marker)) writeFileSync(this.marker, '1\n', { flag: 'wx' })
          const result = await this.manager.setBundleEnabled(official, false)
          if (result.application === 'restart-required') {
            this.phase = 'restart'
            return
          }
          if (result.application !== 'applied') throw Error('DSH could not disable Forge: ' + result.application)
        }
        if (this.closed || this.yielding) return
        if (this.runtime.occupied()) {
          this.phase = 'conflict'
          return
        }
        await this.runtime.mount()
        if (this.closed || this.yielding) await this.runtime.stop()
        else this.phase = 'active'
      } catch (error) {
        await this.runtime.stop()
        if (!this.yielding) await this.restore()
        throw error
      }
    })
  operation(e: Event) {
    if (
      this.closed ||
      this.restoring ||
      e.reason !== 'bundle' ||
      e.target !== official ||
      !e.enabled ||
      e.stage !== 'enable'
    )
      return
    if (e.phase === 'started') {
      this.yielding = true
      this.phase = 'conflict'
      // Drop registrations before DSH reconciles the official patch.
      // DSH 重载官方组件前先撤下本组件的服务。
      const done = this.runtime.stop()
      void this.enqueue(() => done)
    } else if (this.yielding) {
      void this.enqueue(async () => {
        if (this.closed) return
        if (!(await this.officialState())) {
          this.yielding = false
          void this.start()
          return
        }
        rmSync(this.marker, { force: true })
        const result = await this.manager.setPluginEnabled(this.id, false)
        if (result.application !== 'applied')
          this.phase = result.application === 'restart-required' ? 'restart' : 'conflict'
      })
    }
  }
  close() {
    this.closed = true
    return this.runtime.stop()
  }
  disabled() {
    return this.enqueue(() => this.restore())
  }
}

export function connect(ctx: Context, runtime: Runtime) {
  const host = ctx as unknown as Host
  const manager = host.get('pluginManager')
  const dir = host.get('profileContext')?.dir
  const entry = ctx.fiber.entry
  if (!manager || !dir || !entry) return
  const owner = new Ownership(dir, manager, runtime, entry.id, (e) => console.warn('[OpenVulcan Git]', e))
  host.on('plugin-manager/operation', (e) => {
    owner.operation(e)
    if (e.phase === 'settled' && owner.phase === 'waiting') void owner.start()
    if (e.phase !== 'started' || e.stage !== 'enable' || e.enabled !== false) return
    if (
      !(e.reason === 'plugin' && e.target === entry.id) &&
      !(e.reason === 'bundle' && (e.target === 'dsh-openvulcan' || e.target === '@openvulcan/dsh-openvulcan'))
    )
      return
    // A successful hot disable releases this context before 'settled'.
    // 热停用会先释放当前上下文，用一次性根监听等管理器报告本次操作结果。
    const root = ctx[Context.root] as unknown as Host
    const off = root.on('plugin-manager/operation', (result) => {
      if (result.id !== e.id || result.phase === 'started') return
      off()
      if (result.application === 'applied' || result.application === 'restart-required') void owner.disabled()
    })
  })
  ctx.effect(() => {
    let pending: NodeJS.Immediate | undefined
    const ready = host.get('appReady')
    // A hot enable inherits the current HMR transaction even across timers.
    // 热启用时由管理器在事务完成后触发，冷启动则先等宿主空闲。
    const start = () => {
      pending = setImmediate(() => {
        if (owner.phase !== 'waiting') return
        const idle = host.get('hmr')?.runExclusive(async () => {}) ?? Promise.resolve()
        void idle.then(owner.start, () => {
          /* hot enable completes via the settled event */
        })
      })
    }
    const off = ready ? ready.onReady(start) : start()
    return () => {
      off?.()
      clearImmediate(pending)
      return owner.close()
    }
  })
  return owner
}
