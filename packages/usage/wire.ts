import type { Block } from './ledger.ts'
import type { Sample } from './prices.ts'

// A page can split even a single very long session. Keep route strings once per
// page and apply the delta only after the last chunk has arrived.
// 单会话也可以跨页。每页复用模型标识，整批收齐后再应用增量。
export const pageSize = 4096
type Route = [string, string, string | null]
type Point = [number, number, number, number, number, number, number, boolean, number | null, number | null, source?: Sample['source'] | null, tier?: Sample['serviceTier'] | null, media?: Sample['media'] | null, botKind?: Sample['botKind'], botRef?: string | null, estimatedContext?: number | null, estimatedTools?: number | null]
export type Position = [number, number]
export type UsagePage = {
  cursor: string; failed: number; removed?: string[]; next?: Position
  routes: Route[]; chunks: [string, number, Point[]][]
}
export type Projection = { cursor: string; failed: number; blocks: Block[]; removed?: string[] }

export function packPage(view: Projection, position?: Position): UsagePage {
  const { cursor, failed, blocks } = view
  const page: UsagePage = { cursor, failed, routes: [], chunks: [] }
  if (!position && view.removed) page.removed = view.removed
  const ids = new Map<string, Map<string, Map<string | undefined, number>>>()
  let [part, offset] = position ?? [0, 0]
  let left = pageSize
  while (part < blocks.length && left > 0) {
    const { token, records } = blocks[part]!
    const points: Point[] = []
    page.chunks.push([token, offset, points])
    const end = Math.min(offset + left, records.length)
    for (; offset < end; offset++) {
      const r = records[offset]!
      let models = ids.get(r.provider)
      if (!models) ids.set(r.provider, models = new Map())
      let efforts = models.get(r.model)
      if (!efforts) models.set(r.model, efforts = new Map())
      let id = efforts.get(r.effort)
      if (id === undefined) {
        id = page.routes.push([r.provider, r.model, r.effort ?? null]) - 1
        efforts.set(r.effort, id)
      }
      const point: Point = [id, r.time, r.input, r.output, r.read, r.write, r.total, r.attempt, r.latency ?? null, r.speed ?? null]
      if (r.source || r.serviceTier || r.media || r.botKind) point.push(r.source ?? null)
      if (r.serviceTier || r.media || r.botKind) point.push(r.serviceTier ?? null)
      if (r.media || r.botKind) point.push(r.media ?? null)
      if (r.botKind) point.push(r.botKind)
      if (r.botKind && r.botRef) point.push(r.botRef)
      if (r.estimatedContext || r.estimatedTools) {
        point[15] = r.estimatedContext ?? null
        point[16] = r.estimatedTools ?? null
      }
      points.push(point)
    }
    left -= Math.max(1, points.length)
    if (offset === records.length) { part++; offset = 0 }
  }
  if (part < blocks.length) page.next = [part, offset]
  return page
}

export async function receivePages(first: UsagePage, more: (next: Position) => Promise<UsagePage>) {
  const updated = new Map<string, Sample[]>()
  let page = first
  for (;;) {
    if (page.cursor !== first.cursor) throw new Error('Usage snapshot changed.')
    for (const [token, offset, rows] of page.chunks) {
      const records = updated.get(token) ?? []
      if (offset !== records.length) throw new Error('Incomplete usage page.')
      for (const [id, time, input, output, read, write, total, attempt, latency, speed, source, tier, media, botKind, botRef, estimatedContext, estimatedTools] of rows) {
        const [provider, model, effort] = page.routes[id]!
        const row: Sample = { provider, model, time, input, output, read, write, total, attempt }
        if (estimatedContext != null) row.estimatedContext = estimatedContext
        if (estimatedTools != null) row.estimatedTools = estimatedTools
        if (source) row.source = source
        if (botKind) row.botKind = botKind
        if (botKind && botRef) row.botRef = botRef
        if (tier) row.serviceTier = tier
        if (media) row.media = media
        if (effort !== null) row.effort = effort
        if (latency !== null) row.latency = latency
        if (speed !== null) row.speed = speed
        records.push(row)
      }
      updated.set(token, records)
    }
    if (!page.next) break
    page = await more(page.next)
  }
  return (previous?: Map<string, Sample[]>) => {
    if (!first.removed) return updated
    const result = new Map(previous)
    for (const token of first.removed) result.delete(token)
    for (const [token, rows] of updated) result.set(token, rows)
    return result
  }
}
