import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session'
import { Outcomes, outcomePath } from '../../notifications/outcomes.ts'
import { exposeFeature } from './feature.ts'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl', 'connection']

export function watchOutcomes(ctx: Context, outcomes: Outcomes) {
  // Route Bot completions through its panel. The next owner turn in the same project is ordinary again.
  // Bot 回合由协作面板投递，用户接手同一项目会话后恢复普通通知。
  const managed = new WeakSet<object>()
  ctx.on('session/event', (session, event) => {
    if (event.type === 'turn/start') {
      managed.delete(session)
      outcomes.clear(session.id)
    }
    if (session.header.agentPreset === 'openvulcan-assistant') return
    if (event.type === 'user/message' && !managed.has(session)) {
      const kind: string | undefined = event.data.source?.kind
      if (kind === 'cobot' || kind === 'cobot-crew-agent' ||
        ((kind === 'user' || kind === 'goal') && ctx.get('openvulcanBotActor')?.(session.id, event.data))) managed.add(session)
    }
    if (event.type === 'turn/end' && !managed.has(session)) outcomes.end(session.id, event.seq, event.data.reason.kind)
  })
}

export function apply(ctx: Context) {
  exposeFeature(ctx)
  const outcomes = new Outcomes()
  watchOutcomes(ctx, outcomes)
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
