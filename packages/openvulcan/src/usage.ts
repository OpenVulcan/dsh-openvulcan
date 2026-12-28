import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { historyReader } from '../../usage/history.ts'
import { usagePath } from '../../usage/prices.ts'
import { PriceStore } from '../../usage/store.ts'
import { exposeFeature } from './feature.ts'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl', 'sessionPersistence', 'connection']

export function apply(ctx: Context) {
  exposeFeature(ctx)
  const read = historyReader(ctx.sessionPersistence)
  const store = new PriceStore(join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'openvulcan', 'usage'))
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
        const body = JSON.parse(text)
        if (body.action === 'save') await store.set(body.key, body.choice, body.revision)
        else if (body.action === 'refresh') await store.refresh(true)
        else if (body.action !== 'list') return new Response(null, { status: 400 })
        const result = await read()
        return Response.json({ ...result, ...await store.view() }, { headers: { 'Cache-Control': 'no-store' } })
      } catch { return new Response(null, { status: 409 }) }
    },
  }))
}
