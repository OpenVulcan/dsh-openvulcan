import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { historyReader, type HistoryReply } from '../../usage/history.ts'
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
  const read = historyReader(ctx.sessionPersistence)
  const store = new PriceStore(join(resolveDshHome(), 'openvulcan', 'usage'))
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
        if (body?.action === 'save') return respond(await store.set(body.key, body.choice, body.revision))
        if (body?.action === 'refresh') await store.refresh(true)
        else if (body?.action !== 'list') return new Response(null, { status: 400 })
        const history = await read(body.cursor)
        const result = history.cursor === body.cursor ? { cursor: history.cursor, failed: history.failed } : history
        return respond(await store.view(), body.priceVersion, result)
      } catch (error) {
        return new Response(null, { status: error instanceof PriceConflict ? 409 : error instanceof InvalidSelection ? 400 : 500 })
      }
    },
  }))
}
