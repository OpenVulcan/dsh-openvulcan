import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-llm'
import { modelKey } from '../core/catalog.ts'
import { detailsPath, type ModelDetails } from './directory.ts'

export function installDetails(ctx: Context) {
  ctx.inject(['connection'], child => {
    child.effect(() => child.connection.fetch.register({
      path: detailsPath, methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
        const selection = await request.json().catch(() => null)
        if (selection?.action === 'inputs') {
          // RC.1 strips inputModalities from models.catalog. Read each live list once, without resolving each model.
          // 宿主浏览器目录省略了输入类型。按供应商取一次已公布列表，无需逐行查询模型详情。
          const lists = await Promise.all(ctx.llm.listProviders().map(async provider => {
            try {
              const listed = await ctx.llm.listModels(provider.id)
              return listed.flatMap(m => m.inputModalities?.length ? [[modelKey(provider, m), m.inputModalities]] : [])
            } catch { return [] }
          }))
          return Response.json(lists.flat(), { headers: { 'Cache-Control': 'no-store' } })
        }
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
