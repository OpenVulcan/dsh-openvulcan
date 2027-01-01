import forge from '../crew-avatars/forge.webp'
import scout from '../crew-avatars/scout.webp'
import sage from '../crew-avatars/sage.webp'
import guard from '../crew-avatars/guard.webp'
import spark from '../crew-avatars/spark.webp'
import pilot from '../crew-avatars/pilot.webp'
import { mainPortrait, portraitId, portraitIds } from '../core/portrait-ids.ts'

const presets = new Map(portraitIds.map((id, index) => [id, [forge, scout, sage, guard, spark, pilot][index]]))

const cutouts = new Set(presets.values())
const isCutout = src => cutouts.has(src) || undefined

// DSH mounts the sidebar, conversation and settings under independent roots.
// 头像按需读取并跨视图共享，不把图片放进聊天或任务轮询。
export function createPortraits({ ctx, React, h, call }) {
  const rooms = new Map()
  const generation = ctx.connection.generation
  function entry(id) {
    if (!rooms.has(id)) {
      const listeners = new Set()
      let value, pending
      function update(next) {
        pending?.abort()
        pending = undefined
        value = next
        for (const notify of listeners) notify()
      }
      async function load() {
        if (!listeners.size || pending || (generation && !generation.getSnapshot())) return
        const controller = pending = new AbortController()
        try {
          const result = await call('cobot', { op: 'crew', action: 'portrait', room: id }, controller.signal)
          if (!controller.signal.aborted) update(result.portrait)
        } catch {
          if (!controller.signal.aborted) update()
        }
      }
      rooms.set(id, { update, load, get: () => value, subscribe(notify) {
        listeners.add(notify)
        if (listeners.size === 1) void load()
        return () => {
          listeners.delete(notify)
          if (!listeners.size) update()
        }
      } })
    }
    return rooms.get(id)
  }
  ctx.effect(() => {
    const reconnect = generation?.subscribe(() => {
      for (const item of rooms.values()) { item.update(); void item.load() }
    })
    return () => {
      reconnect?.()
      for (const item of rooms.values()) item.update()
      rooms.clear()
    }
  })
  const empty = () => undefined
  function usePortrait(id) {
    const item = id && entry(id)
    return React.useSyncExternalStore(item?.subscribe || empty, item?.get || empty)
  }
  function useSource(id, preset) {
    const current = usePortrait(id)
    return current?.image || presets.get(current?.preset ?? portraitId(preset))
  }
  function Mark({ size = 20 }) {
    const src = useSource('cobot', mainPortrait)
    return h('img', { className: 'ov-bot-cobot-mark', 'data-cutout': isCutout(src), src, width: size, height: size, alt: '', draggable: false })
  }
  function useAvatar() {
    const idle = useSource('cobot', mainPortrait)
    return React.useMemo(() => ({ idle }), [idle])
  }
  function refresh(id, value) {
    const item = rooms.get(id)
    if (item) {
      item.update(value)
      if (!value) void item.load()
    }
  }
  return { Avatar: Mark, Still: Mark, Sidebar: Mark, useAvatar, useMood: () => ({}), useSource, isCutout, usePortrait, refresh, portraitIds }
}
