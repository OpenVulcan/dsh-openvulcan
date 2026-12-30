import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { historyReader, usageSync, type HistoryReply } from '../../usage/history.ts'
import { HistoryChanged, UsageLedger } from '../../usage/ledger.ts'
import { usagePath, type Pricing } from '../../usage/prices.ts'
import { InvalidSelection, PriceConflict, PriceStore } from '../../usage/store.ts'
import { exposeFeature } from './feature.ts'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl', 'sessionPersistence', 'connection']

function respond(pricing: Pricing, known?: string, history?: HistoryReply) {
  const priceVersion = createHash('sha256').update(JSON.stringify(pricing)).digest('base64url')
  return Response.json({ ...history, priceVersion, ...(known === priceVersion ? {} : pricing) },
    { headers: { 'Cache-Control': 'no-store' } })
}

export function apply(ctx: Context) {
  exposeFeature(ctx)
  const directory = join(resolveDshHome(), 'openvulcan', 'usage')
  const storage = ctx.sessionPersistence
  const ledger = new UsageLedger(directory, storage.persistenceId)
  const read = historyReader(storage, ledger)
  const sync = usageSync(storage, ledger)
  const pending = new Set<SessionId>()
  let closed = false, indexing = false
  const capture = async (ids: readonly SessionId[]) => {
    const list = []
    for (const id of ids) {
      const item = await storage.stat(id)
      if (item) list.push(item)
    }
    if (!closed && list.length && await sync(list)) ctx.logger.warn('Some session usage could not be indexed.')
  }
  // Native DSH deletion also dispatches this event before removing the logs.
  // 宿主从其他入口删除会话时，也会在移除日志前通知持有方。
  ctx.on('workspace/session-stop', async ({sessionIds}) => {
    try { await capture(sessionIds) }
    catch { if (!closed) ctx.logger.warn('Could not capture usage before the session stopped.') }
  })
  // Batch changed sessions even with the page closed. A full read reconciles
  // any missed notifications or contended writes.
  // 页面关闭时也批量保存变更。漏掉的通知或写入冲突由下次全量核对补齐。
  ctx.on('session-persistence/flush', ids => { for (const id of ids) pending.add(id) })
  const flush = setInterval(async () => {
    if (closed || indexing || !pending.size) return
    indexing = true
    const ids = [...pending]
    pending.clear()
    try { await capture(ids) }
    catch { if (!closed) ctx.logger.warn('Usage indexing interrupted. The next scan will reconcile history.') }
    finally { indexing = false }
  }, 15000).unref()
  ctx.effect(() => () => { closed = true; clearInterval(flush); ledger.close() }, 'OpenVulcan usage ledger')
  let preview: { ticket: string; cursor: string; before: number; expires: number } | undefined
  const store = new PriceStore(directory)
  const ready = store.init().then(() => true, () => false)
  const update = async () => { if (await ready) await store.refresh() }
  void update()
  const timer = setInterval(update, 60_000).unref()
  ctx.effect(() => () => clearInterval(timer), 'OpenVulcan daily pricing')
  ctx.effect(() => ctx.connection.fetch.register({
    path: usagePath, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
      if (!await ready) return new Response(null, { status: 503 })
      try {
        const text = await request.text()
        if (text.length > 65536) return new Response(null, { status: 413 })
        let body
        try { body = JSON.parse(text) } catch { return new Response(null, { status: 400 }) }
        if (body?.action === 'progress') return Response.json(read.progress(), { headers: { 'Cache-Control': 'no-store' } })
        if (body?.action === 'previewClear') {
          const now = Date.now()
          const before = body.before === 'all' ? now + 1 : body.before
          if (!Number.isSafeInteger(before) || before <= 0 || before > now + 1) return new Response(null, { status: 400 })
          const history = await read()
          if (history.failed || history.cursor !== body.cursor) throw new HistoryChanged()
          let requests = 0, tokens = 0
          for (const row of history.records) {
            if (row.time >= before) continue
            requests++
            tokens += row.total
          }
          preview = requests ? { ticket: randomUUID(), before, cursor: history.cursor, expires: Date.now() + 120000 } : undefined
          return Response.json({ ticket: preview?.ticket, before, requests, tokens }, { headers: { 'Cache-Control': 'no-store' } })
        }
        if (body?.action === 'clear') {
          const plan = preview
          if (!plan || plan.ticket !== body.ticket || plan.expires < Date.now()) throw new HistoryChanged()
          preview = undefined
          const history = await read(plan.cursor)
          if (history.failed || history.cursor !== plan.cursor) throw new HistoryChanged()
          ledger.clear(plan.cursor, plan.before)
          return new Response(null, { status: 204 })
        }
        if (body?.action === 'save') return respond(await store.set(body.key, body.choice, body.revision))
        if (body?.action === 'refresh') await store.refresh(true)
        else if (body?.action !== 'list') return new Response(null, { status: 400 })
        const history = await read(body.cursor)
        const result = history.cursor === body.cursor ? { cursor: history.cursor, failed: history.failed } : history
        return respond(await store.view(), body.priceVersion, result)
      } catch (error) {
        return new Response(null, { status: error instanceof PriceConflict || error instanceof HistoryChanged ? 409 : error instanceof InvalidSelection ? 400 : 500 })
      }
    },
  }))
}
