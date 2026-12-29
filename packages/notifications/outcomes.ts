export const outcomePath = '/api/openvulcan/notifications'
export type Outcome = { seq: number; kind: 'completed' | 'error' }
const lifetime = 60_000
export const sessionLimit = 256

// DSH broadcasts running state but treats a cancelled turn as a read reminder too.
// Keep only the live terminal reason until the client receives the idle transition.
// DSH 的已读提醒包含取消的回合。仅短暂保留实时结果，供客户端在转为空闲时核对。
export class Outcomes {
  private recent = new Map<string, { at: number; result: Outcome }>()

  clear(id: string) { this.recent.delete(id) }

  end(id: string, seq: number, kind: string, now = Date.now()) {
    this.clear(id)
    if (kind !== 'completed' && kind !== 'error') return
    for (const [key, { at }] of this.recent) {
      if (now - at < lifetime && this.recent.size < sessionLimit) break
      this.clear(key)
    }
    this.recent.set(id, { at: now, result: { seq, kind } })
  }

  get(id: string, now = Date.now()) {
    const entry = this.recent.get(id)
    if (entry && now - entry.at < lifetime) return entry.result
    this.clear(id)
  }
}
