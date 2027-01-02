import { mediaRecorder } from '../../usage/media.ts'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-workspace'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { historyReader, usageSync, type HistoryReply } from '../../usage/history.ts'
import { LiveUsage } from '../../usage/live.ts'
import { detectionRecorder } from '../../usage/detection.ts'
import type { UsagePage } from '../../usage/wire.ts'
import { guardDeletion } from '../../usage/deletion.ts'
import { digest, HistoryChanged, UsageLedger } from '../../usage/ledger.ts'
import { usagePath, type Pricing } from '../../usage/prices.ts'
import { InvalidSelection, PriceConflict, PriceStore } from '../../usage/store.ts'
import { exposeFeature } from './feature.ts'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl', 'sessionPersistence', 'connection']

export function apply(ctx: Context) {
  exposeFeature(ctx)
  const directory = join(resolveDshHome(), 'openvulcan', 'usage')
  const storage = ctx.sessionPersistence
  const ledger = new UsageLedger(directory, storage.persistenceId)
  ctx.provide('openvulcanBotUsage', (id,row) => {
    try {
      ledger.replace([{ key: 'collaboration:' + digest(id), revision: '1', records: [row] }])
    } catch { ctx.logger.warn('Could not save collaboration usage.') }
  })
  ctx.provide('openvulcanMediaUsage', mediaRecorder(ledger, () => ctx.logger.warn('Could not save media usage.')))
  ctx.provide('openvulcanDetectionUsage', detectionRecorder(ledger, () => ctx.logger.warn('Could not save model detection usage.')))
  const actor: import('../../usage/history.ts').BotActor = (id, input) => ctx.get('openvulcanBotActor')?.(id, input)
  const live = new LiveUsage(() => ctx.get('sessions'), storage, ledger, actor)
  const lifetime = new AbortController()
  const sync = usageSync(storage, ledger, live, actor, lifetime.signal)
  const read = historyReader(storage, ledger, sync)
  const pending = new Set<SessionId>()
  let closed = false
  let indexing: Promise<void> | undefined
  const capture = async (ids: readonly SessionId[]) => {
    const list = []
    for (const id of ids) {
      if (closed) return
      const item = await storage.stat(id)
      if (item) list.push(item)
    }
    if (!closed && list.length && await sync(list)) ctx.logger.warn('Some session usage could not be indexed.')
  }
  // Stop listeners cannot veto deletion. Recheck after the last flush with the
  // write lock held, before DSH is allowed to remove any member of the group.
  // 停止监听器不能否决删除，持锁后再次确认最后的日志已入库，失败时整组停止。
  if (typeof storage.reserveDeletion === 'function') ctx.effect(() => guardDeletion(storage, async id => {
    const item = await storage.stat(id)
    if (item && (closed || await sync([item]))) throw new Error('Session usage could not be saved. Retry deletion.')
    pending.delete(id)
  }), 'OpenVulcan usage deletion guard')
  ctx.on('workspace/session-stop', async ({sessionIds}) => {
    try { await capture(sessionIds) }
    catch { if (!closed) ctx.logger.warn('Could not capture usage before the session stopped.') }
  })
  // Fold on commit, publish only after DSH's batched durability notification.
  // Keep the event listener synchronous and free of disk I/O.
  // 实时事件只做内存计量，宿主批量通知落盘后再写入统计库。
  ctx.on('session/event', (session, event) => live.event(session, event))
  const drain = async () => {
    while (!closed && pending.size) {
      const ids = [...pending]
      pending.clear()
      try { await capture(ids) }
      catch { if (!closed) ctx.logger.warn('Usage indexing interrupted. The next scan will reconcile history.') }
    }
  }
  const schedule = () => {
    if (closed || indexing || !pending.size) return
    indexing = drain().finally(() => { indexing = undefined; schedule() })
  }
  ctx.on('session-persistence/flush', ids => {
    // Detached logs are reconciled on stop, deletion or the next dashboard
    // scan. A background notification must not keep reopening a cold log.
    // 未加载的会话由停止、删除或打开统计页时核对，后台通知只处理活跃会话。
    const sessions = ctx.get('sessions')
    for (const id of ids) if (sessions?.get(id)) pending.add(id)
    schedule()
  })
  ctx.effect(() => async () => {
    closed = true
    lifetime.abort()
    pending.clear()
    if (indexing) await indexing
    ledger.close()
  }, 'OpenVulcan usage ledger')
  let preview: { ticket: string; cursor: string; before: number; expires: number } | undefined
  const store = new PriceStore(directory)
  function respond(pricing: Pricing, known?: string, history?: HistoryReply | UsagePage) {
    const priceVersion = store.priceVersion(pricing)
    return Response.json({ ...history, priceVersion, ...(known === priceVersion ? {} : pricing) },
      { headers: { 'Cache-Control': 'no-store' } })
  }
  ctx.provide('openvulcanMediaPrices', () => store.snapshot)
  const ready = store.init().then(() => true, () => false)
  ctx.provide('openvulcanTaskPrices', async () => {
    if (!await ready || closed) throw new Error('Pricing unavailable.')
    return store.view()
  })
  const update = async () => { if (await ready && !closed) await store.refresh() }
  void update()
  const timer = setInterval(update, 60_000).unref()
  ctx.effect(() => () => {
    clearInterval(timer)
    store.dispose()
  }, 'OpenVulcan daily pricing')
  ctx.effect(() => ctx.connection.fetch.register({
    path: usagePath, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
      if (!await ready || closed) return new Response(null, { status: 503 })
      try {
        const text = await request.text()
        if (closed) return new Response(null, { status: 503 })
        if (text.length > 65536) return new Response(null, { status: 413 })
        let body
        try { body = JSON.parse(text) } catch { return new Response(null, { status: 400 }) }
        if (body?.action === 'progress') return Response.json(read.progress(), { headers: { 'Cache-Control': 'no-store' } })
        if (body?.action === 'page') return Response.json(read.more(body.cursor, body.snapshot, body.next),
          { headers: { 'Cache-Control': 'no-store' } })
        if (body?.action === 'previewClear') {
          const now = Date.now()
          const before = body.before === 'all' ? now + 1 : body.before
          if (!Number.isSafeInteger(before) || before <= 0 || before > now + 1) return new Response(null, { status: 400 })
          const history = await read.project()
          if (history.failed || history.cursor !== body.cursor) throw new HistoryChanged()
          let requests = 0, tokens = 0
          for (const block of history.blocks) for (const row of block.records) {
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
        if (body.paged === true) return respond(await store.view(), body.priceVersion, await read.page(body.cursor))
        const history = await read(body.cursor)
        const result = history.cursor === body.cursor ? { cursor: history.cursor, failed: history.failed } : history
        return respond(await store.view(), body.priceVersion, result)
      } catch (error) {
        return new Response(null, { status: error instanceof PriceConflict || error instanceof HistoryChanged ? 409 : error instanceof InvalidSelection ? 400 : 500 })
      }
    },
  }))
}
