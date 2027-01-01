import { AsyncLocalStorage } from 'node:async_hooks'
import type { Context } from '@deepseek-ai/cordis'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import { controllerLifecycle } from '../archive/writers.ts'
import { deleteChecked, nativeDeletion, scheduledBindings, unboundSession } from '../archive/session-deletion.ts'
import { guardDeletion } from '../usage/deletion.ts'
import { stillEmpty, type Artifact } from './inventory.ts'
import type { Source } from './reader.ts'

export interface Candidate {
  source: Source
  archived: boolean
  workspace?: string
  setupCount: number
  live?: WeakRef<Session>
}

// A removed workspace can leave its unused New Session loaded in DSH.
// Compare the live log length as well as the turn boundary: a queued write
// may not be visible in the file yet. Never release a reusable project blank.
// 移除项目后，DSH 可能仍加载着空白会话。校验尚未落盘的事件与回合状态，
// 不释放仍可被项目复用的空白会话。
function idleWriter(ctx: Context, live: Session, setupCount: number) {
  const id = live.header.id
  if (live.seq!==setupCount || live.currentBatchPublication || ctx.workspaceRegistry.resolveBySession(id)) return
  try {
    const agents = ctx.get('agents')
    const agent = agents?.get(id)
    if (!agents || !agent || agent.session!==live || agent.status!=='idle') return
    const boundary = agents.turnBoundaryOf(live)
    if (boundary.lastTurn!==0 || boundary.openTurnStartSeq!==null) return
    return nativeDeletion(ctx.workspaceRegistry) ? 'host' : controllerLifecycle(ctx,id)
  } catch {
    // An unsupported lifecycle must not prevent read-only analysis.
    // 宿主生命周期不兼容时仍保留只读分析。
    return
  }
}

export async function eligible(ctx: Context, items: Map<string,Artifact>, skippedProjects: number, live: Map<SessionId,Session>) {
  const {sessionPersistence:storage,workspaceRegistry:registry} = ctx
  const sessions = ctx.get('sessions')
  const allowed = new Map<string,Candidate>()
  if (!sessions || !storage.capabilities?.().delete || typeof storage.reserveDeletion!=='function' ||
      typeof registry.deleteSession!=='function') return 'noCleanup' as const
  if (skippedProjects) return 'incomplete' as const
  const bindings = await scheduledBindings(ctx)
  if (!bindings) return 'incomplete' as const
  const protectedIds = new Set([...registry.pinnedSessionIds, ...bindings.values()])
  for (const {header} of live.values()) {
    if (header.parentSession) protectedIds.add(header.parentSession)
  }
  for (const {header} of items.values()) {
    // DSH enumerates all headers and cascades deletions. An incomplete
    // inventory cannot establish that a session is independent.
    // DSH 会遍历全部文件头并级联删除。清单不完整时无法确认会话关联关系。
    if (!header) return 'incomplete' as const
    if (header.parentSession) protectedIds.add(header.parentSession)
  }
  const archived = new Set(registry.archivedSessionIds)
  for (const {setupCount,header,source} of items.values()) {
    if (setupCount===undefined || !header || !source || protectedIds.has(header.id)) continue
    const session = live.get(header.id)
    if (session && !idleWriter(ctx,session,setupCount)) continue
    allowed.set(header.id,{source,setupCount,archived:archived.has(header.id),
      workspace:registry.resolveBySession(header.id)?.id,live:session && new WeakRef(session)})
  }
  return allowed
}

// Check the exact previewed log both before DSH sends stop notifications
// and after it has reserved the writer. Reject any unexpected cascade.
// 宿主发出停止通知前和取得写锁后均复核原日志，拒绝任何额外的级联删除。
export async function removeEmpty(ctx: Context, candidate: Candidate, signal: AbortSignal) {
  const {source,archived,workspace} = candidate
  const {sessionPersistence:storage,workspaceRegistry:registry} = ctx
  const id = source.id as SessionId
  const check = (expected?: Session) => {
    signal.throwIfAborted()
    const sessions = ctx.get('sessions')
    if (!sessions || sessions.list().some(s=>(s.header.id===id && s!==expected) || s.header.parentSession===id) ||
        registry.pinnedSessionIds.includes(id) || registry.archivedSessionIds.includes(id)!==archived ||
        registry.resolveBySession(id)?.id!==workspace) throw new Error('Session state changed.')
  }
  if (!await stillEmpty(source,signal) || !await unboundSession(ctx,id)) return false
  if (ctx.waterfall && (await ctx.waterfall('workspace/session-activity', {sessionId:id}, async()=>[])).length) return false
  let expected: Session | undefined
  if (candidate.live) {
    const live = candidate.live.deref()
    if (!live || workspace!==undefined || ctx.get('sessions')?.get(id)!==live) return false
    check(live)
    const dispose = idleWriter(ctx,live,candidate.setupCount)
    if (!dispose) return false
    if (dispose === 'host') expected = live
    else {
      await dispose()
      if (!await stillEmpty(source,signal)) return false
    }
  }
  check(expected)
  const scope = new AsyncLocalStorage<boolean>()
  const off = guardDeletion(storage,async reserved=>{
    if (!scope.getStore()) return
    if (reserved!==id || !await unboundSession(ctx,id) || !await stillEmpty(source,signal) || (await storage.stat(id))?.revision!==source.revision)
      throw new Error('Session deletion no longer matches the preview.')
    return check
  })
  try {
    const removed = await scope.run(true,()=>deleteChecked(registry,id,check))
    return removed.length===1 && removed[0]===id
  } finally {
    off()
    scope.disable()
  }
}
