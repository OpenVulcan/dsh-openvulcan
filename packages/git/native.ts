import type { Context } from '@deepseek-ai/cordis'
import { EntryTree } from '@deepseek-ai/cordis-plugin-loader'
import type { Session } from '@deepseek-ai/dsh-session'
import { SessionPanel, ForgePanelController, WorktreeService, ownerView } from 'openvulcan:git-host'
import { RecentLookups } from './cache.ts'
import type { GitService } from './service.ts'

// Names drive the host's own UI graph and Typert descriptors. Keep these entries
// on our disposable subtree; never modify the installed plugins or their prototypes.
// 使用宿主的模块名发现原生 UI 和协议。适配只作用于本组件的内存子树。
const modules = {
  worktree: 'dsh-experimental-worktree',
  tools: 'dsh-experimental-tool-worktree',
  worktreeUi: 'dsh-client-ui-worktree',
  forge: 'dsh-experimental-forge',
  github: 'dsh-experimental-forge-github',
  gitlab: 'dsh-forge-gitlab',
  session: 'dsh-experimental-forge-session',
  panel: 'dsh-experimental-client-ui-forge',
}
const rows = Object.entries(modules).map(([id, name]) => ({ id, name: '@deepseek-ai/' + name }))
type PanelBase = {
  home: Context
  config: object
  panels: Map<Session, SessionPanel>
  keptPanels: WeakMap<Session, unknown>
  reviewRevisions: Map<string, number>
  panelOf(session: Session): SessionPanel
}
type WorktreeBase = {
  queryRunner(policy: { mode: string; workspaceRoot: string }, signal: AbortSignal, limit?: number): unknown
  inspectSource(session: Session, signal: AbortSignal): Promise<unknown>
}
type Repository = { forge: string; host: string; owner: string; name: string }
type HostName = Pick<Repository, 'forge' | 'host'>
type ForgeBase = {
  readiness(host: HostName, signal: AbortSignal): Promise<unknown>
  findByHead(repo: Repository, branch: string, signal: AbortSignal): Promise<unknown>
}
type Base<T> = new (...args: never[]) => T

export class NativeTree extends EntryTree {
  private implementations = new Map<string, unknown>()
  private parent: EntryTree
  constructor(
    ctx: Context,
    private service: GitService,
  ) {
    super(ctx)
    this.parent = ctx.fiber.entry!.parent.tree
  }
  commit() {}
  override import(name: string, stack?: () => string[]) {
    return this.implementations.get(name) ?? this.parent.import(name, stack)
  }
  async prepare() {
    const loaded = new Map(
      await Promise.all(rows.map(async ({ name, id }) => [id, await this.parent.import(name)] as const)),
    )
    const Panel = ForgePanelController as Base<PanelBase>
    const Worktree = WorktreeService as Base<WorktreeBase>
    const Forge = loaded.get('forge')?.default as Base<ForgeBase>
    const revisionKey = loaded.get('forge').changeRequestKey
    if (
      typeof loaded.get('panel')?.default?.prototype.panelOf !== 'function' ||
      typeof loaded.get('worktree')?.default?.prototype.queryRunner !== 'function' ||
      typeof Panel?.prototype.panelOf !== 'function' ||
      typeof Worktree?.prototype.inspectSource !== 'function' ||
      typeof Forge?.prototype.readiness !== 'function' ||
      typeof Forge?.prototype.findByHead !== 'function' ||
      typeof revisionKey !== 'function'
    )
      throw Error('incompatible-dsh')
    const service = this.service
    const home = this.ctx
    const recent = new RecentLookups<unknown>(10_000)
    class LocalForge extends Forge {
      override readiness(host: HostName, signal: AbortSignal) {
        if (!ownerView(home)) return super.readiness(host, signal)
        return recent.read(
          JSON.stringify([host.forge, host.host]),
          signal,
          () => super.readiness(host, signal),
          () => true,
        )
      }
      override findByHead(repo: Repository, branch: string, signal: AbortSignal) {
        if (!ownerView(home)) return super.findByHead(repo, branch, signal)
        // Always bind live PRs from the host. Only reuse a known empty result.
        // 有关联的变更请求由宿主处理，仅复用近期没有匹配项的结果。
        return recent.read(
          JSON.stringify([repo.forge, repo.host, repo.owner, repo.name, branch]),
          signal,
          () => super.findByHead(repo, branch, signal),
          (v) => Array.isArray(v) && !v.length,
        )
      }
    }
    class LocalPanel extends Panel {
      override panelOf(session: Session) {
        const current = this.panels.get(session)
        if (current) return current
        class LocalSessionPanel extends SessionPanel {
          override refresh() {
            recent.clear()
            service.refresh(session)
            return super.refresh()
          }
        }
        const created = new LocalSessionPanel(
          this.home,
          this.config,
          session,
          (ref) => this.reviewRevisions.get(revisionKey(ref)) ?? 0,
          this.keptPanels.get(session),
          () => {
            if (this.panels.get(session) !== created) return
            this.panels.delete(session)
            service.release(session)
            this.keptPanels.set(session, created.keep())
            void created.dispose()
          },
        )
        this.panels.set(session, created)
        service.bind(session, () => created.reinspect())
        return created
      }
    }
    class LocalWorktree extends Worktree {
      // DSH separates UI queries from the gitRunner used by worktree tools.
      // 工作树界面只读查询与 AI 工具执行使用不同的运行器。
      override queryRunner(policy: { mode: string; workspaceRoot: string }, signal: AbortSignal, limit?: number) {
        return super.queryRunner(ownerView(home) ? { ...policy, mode: 'danger-full-access' } : policy, signal, limit)
      }
      override inspectSource(session: Session, signal: AbortSignal) {
        return service.source(session, signal)
      }
    }
    this.implementations.set('@deepseek-ai/' + modules.forge, { default: LocalForge })
    this.implementations.set('@deepseek-ai/' + modules.panel, { default: LocalPanel })
    this.implementations.set('@deepseek-ai/' + modules.worktree, { default: LocalWorktree })
  }
  occupied() {
    return [...this.ctx.loader.entries()].some(
      (e) => e.parent.tree !== this && !e.disabled && rows.some((row) => row.name === e.options.name),
    )
  }
  async mount() {
    // A newly activated component must not reclaim an existing user's checkout on archive.
    await this.root.update(
      rows.map((r) => (r.id === 'worktree' ? { ...r, config: { retainOnArchive: true } } : { ...r })),
    )
    await this.await()
    for (const { id } of rows) {
      const fiber = this.store[id]?.fiber
      await fiber?.await()
      // The parent has already activated when the host signals readiness.
      if (!fiber || fiber.state !== this.ctx.fiber.state) throw Error('DSH dependency unavailable: ' + id)
    }
  }
  async stop() {
    const tasks = Object.values(this.store)
      .map((entry) => entry.fiber)
      .filter((f) => f !== undefined)
    this.root.stop()
    this.root.data = []
    await Promise.allSettled(tasks.map((f) => f.dispose()))
  }
}
