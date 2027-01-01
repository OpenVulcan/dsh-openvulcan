import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { nativeDeletion } from './session-deletion.ts'

type Registry = Pick<Context['agents'], 'create' | 'resume' | 'get'>
type Handle = Awaited<ReturnType<Registry['create']>>

// Handles created before a hot reload are lost, but the session controller still
// owns the exact same teardown. Never dispose a scope or guess between owners.
// 热重载前的句柄已丢失，控制器仍持有同一会话的清理入口。只接受唯一匹配，不释放整个作用域。
function existingLifecycle(owner: Context['fiber'], id: SessionId) {
  const effects = owner._disposables
  if (owner.signal?.aborted || typeof effects?.[Symbol.iterator] !== 'function') return
  const label = `agentLoop.lifecycle(${id})`
  const matches = [...effects].filter(dispose => typeof dispose === 'function' &&
    Object.getOwnPropertyDescriptor(dispose, Context.effect)?.value?.label === label)
  if (matches.length === 1) return matches[0]
}

// DSH's session controller keeps the Agent but drops its public handle. A stopped
// turn still owns the JSONL writer. Remember only this controller's handles,
// keyed by the live session object so a replacement never inherits a disposer.
// 宿主会话控制器仅保留 Agent，回合停止后仍持有写锁。仅记录该控制器的公开句柄，
// 按活会话对象匹配，避免重建同 ID 会话后误用旧句柄。
export function trackWriters(registry: Registry, owner: Context['fiber']) {
  const handles = new WeakMap<object, Handle>()
  const cleanup: (() => void)[] = []
  let active = true
  function close() {
    active = false
    for (const restore of cleanup.splice(0).reverse()) restore()
  }
  try {
    for (const key of ['create', 'resume'] as const) {
      const descriptor = Object.getOwnPropertyDescriptor(registry, key)
      const original = descriptor?.value ?? registry[key]
      if (typeof original !== 'function' || !(descriptor ? descriptor.configurable : Object.isExtensible(registry))) continue
      function wrapped(this: {ctx: Context}, ...args: unknown[]) {
        const owned = active && this.ctx?.fiber === owner
        const pending: Promise<Handle> = Reflect.apply(original, this, args)
        if (!owned) return pending
        return pending.then(handle => {
          if (active && typeof handle.dispose === 'function') handles.set(handle.agent.session, handle)
          return handle
        })
      }
      Object.defineProperty(registry, key, { configurable: true, writable: true, value: wrapped })
      cleanup.push(() => {
        if (Object.getOwnPropertyDescriptor(registry, key)?.value !== wrapped) return
        if (descriptor) Object.defineProperty(registry, key, descriptor)
        else Reflect.deleteProperty(registry, key)
      })
    }
  } catch (error) { close(); throw error }
  return {
    close,
    async release(id: SessionId, session: object) {
      if (!active) return false
      const agent = registry.get(id)
      if (!agent || agent.session !== session || agent.status !== 'idle') return false
      const handle = handles.get(session)
      if (handle) {
        if (handle.agent !== agent) return false
        await handle.dispose()
        handles.delete(session)
      } else {
        const dispose = existingLifecycle(owner, id)
        if (!dispose) return false
        await dispose()
      }
      return !registry.get(id)
    },
  }
}

// Cordis traces service.ctx to the caller. The descriptor retains the defining fiber.
// Cordis 会将 service.ctx 绑定到调用方，原属性描述符保留服务所属的生命周期。
function controllerOwner(ctx: Context): Context['fiber'] | undefined {
  const controller = ctx.get('sessionController')
  return controller && Object.getOwnPropertyDescriptor(controller, 'ctx')?.value?.fiber
}

// Optimization must work independently of the archive plugin, without
// installing a second wrapper around the agent registry.
// 会话优化可以独立于归档管理运行，不重复包装宿主的 Agent 注册表。
export function controllerLifecycle(ctx: Context, id: SessionId) {
  const owner = controllerOwner(ctx)
  return owner && existingLifecycle(owner,id)
}

export function archiveWriters(ctx: Context) {
  if (nativeDeletion(ctx.workspaceRegistry)) return
  let current: ReturnType<typeof trackWriters> | undefined
  ctx.inject(['agents', 'sessionController'], scope => {
    const registry = scope.get('agents')
    const owner = controllerOwner(scope)
    if (!owner || !registry) return
    scope.effect(() => {
      const writers = current = trackWriters(registry, owner)
      return () => {
        if (current === writers) current = undefined
        writers.close()
      }
    }, 'OpenVulcan archived session writers')
  })
  return (id: SessionId, session: object) => current?.release(id, session)
}
