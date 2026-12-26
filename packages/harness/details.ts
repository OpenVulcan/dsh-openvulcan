import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-llm'
import { detailsPath, type ModelDetails } from './directory.ts'

export function installDetails(ctx: Context) {
  ctx.inject(['connection'], child => {
    child.effect(() => child.connection.fetch.register({
      path: detailsPath, methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
        const selection = await request.json().catch(() => null)
        if (typeof selection?.provider !== 'string' || typeof selection?.model !== 'string') {
          return new Response(null, { status: 400 })
        }
        const { provider, model } = selection
        try {
          // Only inspect routes advertised by the live adapter. Never return its configuration.
          // 只查询当前已公布的路由，响应中不包含适配器配置。
          const listed = (await ctx.llm.listModels(provider)).find(item => item.id === model)
          if (!listed) return new Response(null, { status: 404 })
          const info = await ctx.llm.resolveModelInfo(provider, model, request.signal)
          const details: ModelDetails = {
            contextWindow: info.context?.contextWindow,
            defaultMaxTokens: info.defaultMaxTokens,
            input: info.inputModalities ?? listed.inputModalities,
          }
          return Response.json(details, { headers: { 'Cache-Control': 'no-store' } })
        } catch { return new Response(null, { status: 409 }) }
      },
    }))
  })
}
