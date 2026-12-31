import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { exposeFeature } from './feature.ts'
import { analysisPath, batchLimit } from '../../optimization/contracts.ts'
import { AnalysisService } from '../../optimization/service.ts'

export { Config } from './feature.ts'
export const inject = ['openvulcanControl','connection','workspaceRegistry','sessionPersistence']

export function apply(ctx: Context) {
  exposeFeature(ctx)
  const service = new AnalysisService(ctx)
  ctx.on('workspace/session-unarchiving', ({sessionId})=>service.beforeRestore(sessionId))
  ctx.effect(() => () => service.dispose(), 'OpenVulcan storage analysis')
  ctx.effect(() => ctx.connection.fetch.register({
    path:analysisPath, methods:['POST'], requestBody:'buffered',
    async fetch(request) {
      if (request.headers.get('x-openvulcan') !== '1') return new Response(null,{status:403})
      const body = await request.text()
      if (body.length > 128 + batchLimit * 68) return new Response(null,{status:413})
      let input
      try { input = JSON.parse(body) } catch { return new Response(null,{status:400}) }
      if (!input || typeof input !== 'object') return new Response(null,{status:400})
      try {
        const value = await service.request(input.action,input.key,request.signal)
        return Response.json(value,{headers:{'Cache-Control':'no-store'}})
      } catch {
        return Response.json({issue:'failed'},{status:409})
      }
    },
  }))
}
