import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session'
import { Outcomes, outcomePath } from '../../notifications/outcomes.ts'
import { exposeFeature } from './feature.ts'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl', 'connection']

export function apply(ctx: Context) {
  exposeFeature(ctx)
  const outcomes = new Outcomes()
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') outcomes.clear(session.id)
    if (event.type === 'turn/end') outcomes.end(session.id, event.seq, event.data.reason.kind)
  })
  ctx.effect(() => ctx.connection.fetch.register({
    path: outcomePath, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
      const id = await request.text()
      if (!id || id.length > 256) return new Response(null, { status: 400 })
      return Response.json(outcomes.get(id) ?? null, { headers: { 'Cache-Control': 'no-store' } })
    },
  }))
}
