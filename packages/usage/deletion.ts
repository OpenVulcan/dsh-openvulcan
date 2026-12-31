import type { SessionId } from '@deepseek-ai/dsh-session'
import type { SessionPersistence } from '@deepseek-ai/dsh-session-persistence'

type Guard = (id: SessionId) => Promise<void | (() => void)>
const key = 'reserveDeletion'
// Archive and usage are separate bundles. Share one reversible hook per storage instance.
// 两个独立插件在同一个存储实例上共用锁内检查，最后一个退出时恢复原方法。
const guardsKey = Symbol.for('openvulcan.deletion.guards.v1')
type Reserve = SessionPersistence['reserveDeletion'] & { [guardsKey]?: {
  guards: Set<Guard>
  restore(): void
  rewrite(id:SessionId,signal:AbortSignal):Promise<{release():Promise<void>}>
} }

// Rewriting a log requires the same native writer lease, but never deletes
// a session. Do not run deletion indexing (which may load a huge tool event)
// and never expose the native delete method to a rewrite caller.
// 重写只需要宿主写锁。不触发可能加载超大事件的删除前补采，也不暴露删除接口。
export async function reserveRewrite(storage:SessionPersistence,id:SessionId,signal:AbortSignal) {
  const reserve:Reserve=Object.getOwnPropertyDescriptor(storage,key)?.value ?? storage[key]
  const hooks=reserve[guardsKey]
  if (hooks) return hooks.rewrite(id,signal)
  const lock=await reserve.call(storage,id,{signal})
  return {release:()=>lock.release()}
}

export function guardDeletion(storage: SessionPersistence, guard: Guard) {
  const descriptor = Object.getOwnPropertyDescriptor(storage, key)
  let reserve: Reserve = descriptor?.value ?? storage[key]
  if (typeof reserve !== 'function') throw new Error('Session deletion reservations are unavailable.')
  if (!reserve[guardsKey]) {
    const original = reserve
    const guards = new Set<Guard>()
    reserve = async function (this: SessionPersistence, id, options) {
      const hooks = [...guards]
      const lock = await original.call(this, id, options)
      try {
        const checks: (() => void)[] = []
        for (const hook of hooks) {
          const check = await hook(id)
          if (check) checks.push(check)
        }
        if (!checks.length) return lock
        return {
          async delete() {
            for (const check of checks) check()
            return lock.delete()
          },
          release: () => lock.release(),
          [Symbol.asyncDispose]: () => lock[Symbol.asyncDispose](),
        }
      } catch (error) {
        await lock.release()
        throw error
      }
    }
    const restore = () => {
      if (Object.getOwnPropertyDescriptor(storage, key)?.value !== reserve) return
      if (descriptor) Object.defineProperty(storage, key, descriptor)
      else Reflect.deleteProperty(storage, key)
    }
    reserve[guardsKey] = { guards, restore, async rewrite(id,signal) {
      const lock=await original.call(storage,id,{signal})
      return {release:()=>lock.release()}
    } }
    Object.defineProperty(storage, key, { configurable: true, writable: true, value: reserve })
  }
  const { guards, restore } = reserve[guardsKey]!
  guards.add(guard)
  return () => {
    if (guards.delete(guard) && !guards.size) restore()
  }
}
