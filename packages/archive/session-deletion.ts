import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-workspace'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'api-session/removed'(sessionId: SessionId): void
  }
}

type Registry = Context['workspaceRegistry']
interface DeletionRegistry {
  readonly canDeleteSessions: boolean
  deleteSession(id: SessionId, options?: { precondition: () => Promise<boolean> }): Promise<readonly SessionId[]>
}

// The capability getter, stop/release controller and locked precondition shipped together.
// 即使后端不允许删除，具有该能力字段的宿主也已接管释放写入器和广播事件。
export function nativeDeletion(registry: Registry) {
  return typeof (registry as unknown as DeletionRegistry).canDeleteSessions === 'boolean'
}

export function deleteChecked(registry: Registry, id: SessionId, check: () => void) {
  if (!nativeDeletion(registry)) return registry.deleteSession(id)
  const native = registry as unknown as DeletionRegistry
  if (!native.canDeleteSessions) throw new Error('Session deletion is disabled.')
  return native.deleteSession(id, { precondition: async () => { check(); return true } })
}

type Target = { kind: 'session' | 'new_once'; sessionId: SessionId } | { kind: 'new' }

// Empty logs may already be automation destinations, including paused tasks.
// 空会话可能是暂停中任务的投递目标，不能等到 session-stop 之后再判断。
type ScheduleHost = { get(name: 'schedule'): unknown }

export async function scheduledBindings(ctx: ScheduleHost): Promise<Map<string, SessionId> | undefined> {
  const schedule = ctx.get('schedule') as { catalog(): Promise<{ id: string; target: Target }[]> } | undefined
  const bindings = new Map<string, SessionId>()
  if (!schedule) return bindings
  try {
    for (const {id,target} of await schedule.catalog()) {
      if (target.kind === 'new') continue
      if ((target.kind !== 'session' && target.kind !== 'new_once') || !target.sessionId || !id || bindings.has(id)) return
      bindings.set(id,target.sessionId)
    }
    return bindings
  } catch { return }
}

export async function unboundSession(ctx: ScheduleHost, id: string) {
  const bindings = await scheduledBindings(ctx)
  return !!bindings && ![...bindings.values()].some(target => target === id)
}

interface Task {
  record: { id: string }
  target: Target
  pendingDelivery?: { targetSessionId: SessionId }
}

// The legacy public edit API notifies participants and cannot clear a single reservation.
// 旧版公开编辑接口会通知参与会话，且不能单独释放投递预约。只在宿主自身队列中操作。
interface LegacySchedule {
  serialize(work: () => Promise<void>): Promise<void>
  getDomain(): Promise<{ table(name: 'tasks'): {
    entries(): Iterable<[string, Task]>
    put(id: string, task: Task): Promise<void>
  } }>
  removeRows(ids: string[], label: string, rearm: boolean): Promise<number>
  emitChanged(): void
}

async function forgetTargets(schedule: LegacySchedule, gone: ReadonlySet<SessionId>) {
  if (typeof schedule.serialize !== 'function' || typeof schedule.getDomain !== 'function' ||
      typeof schedule.removeRows !== 'function' || typeof schedule.emitChanged !== 'function')
    throw new Error('Unsupported legacy scheduler.')
  await schedule.serialize(async () => {
    const tasks = (await schedule.getDomain()).table('tasks')
    const remove: string[] = []
    const release: Task[] = []
    for (const [key, task] of tasks.entries()) {
      if (key !== task.record.id) throw new Error('Invalid schedule record identity.')
      // Participants, previous deliveries and creators can be shared across sessions.
      // 只有实际投递目标决定任务归属，不能按创建者、参与会话或历史回执清理。
      const target = task.target
      if (target.kind === 'new') {
        if (task.pendingDelivery && gone.has(task.pendingDelivery.targetSessionId)) release.push(task)
      } else if ((target.kind === 'session' || target.kind === 'new_once') && gone.has(target.sessionId)) {
        remove.push(key)
      }
    }
    for (const { pendingDelivery: _, ...task } of release) await tasks.put(task.record.id, task)
    if (release.length) schedule.emitChanged()
    if (remove.length) await schedule.removeRows(remove, 'OpenVulcan schedule cleanup failed', true)
  })
}

// One owner for archive, empty-session cleanup and Bot deletions, even if archive is disabled.
// 归档、空会话和 Bot 删除共用一次监听。普通归档和历史重写都不能触发清理。
export function installDeletionBridge(ctx: Context) {
  if (nativeDeletion(ctx.workspaceRegistry)) return
  ctx.on('workspace/session-deleted', async ({ sessionIds }) => {
    const gone = new Set(sessionIds)
    for (const id of gone) ctx.emit('api-session/removed', id)
    const schedule = ctx.get('schedule') as LegacySchedule | undefined
    if (!schedule || !gone.size || 'forgetDeletedSessions' in schedule) return
    try {
      await forgetTargets(schedule, gone)
    } catch (error) {
      // Re-read the table in a fresh queue slot after a partial storage failure.
      // 部分写入失败后重新入队，重读任务，并排除已被重建的会话。
      ctx.logger.warn('Retrying legacy schedule cleanup after session deletion.', error)
      for (const id of gone) {
        if (await ctx.sessionPersistence.stat(id) || ctx.get('sessions')?.get(id)) gone.delete(id)
      }
      if (gone.size && !ctx.fiber.signal.aborted) await forgetTargets(schedule, gone)
    }
  })
}
