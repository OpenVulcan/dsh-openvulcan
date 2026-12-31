import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-llm'
import { modelKey } from '../core/catalog.ts'
import { detailsPath, type ModelDetails } from './directory.ts'
import type { SpeedOptions } from '../provider-chatgpt/contracts.ts'

export function installDetails(ctx: Context, library: Context['llm']['listModels'] = id => ctx.llm.listModels(id),
  speeds?: (id: string, model: string, signal: AbortSignal) => Promise<SpeedOptions | undefined> | undefined) {
  ctx.inject(['connection'], child => {
    child.effect(() => child.connection.fetch.register({
      path: detailsPath, methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
        const selection = await request.json().catch(() => null)
        if (selection?.action === 'library') {
          // Only the manager needs withdrawn models. Never resolve or invoke a
          // disabled model to obtain its details, or serialize an entire adapter.
          // 仅管理页需要已撤下的模型。只取清单字段，不解析或调用已关闭模型。
          const headers = new Headers({ 'Cache-Control': 'no-store' })
          const groups = await Promise.all(ctx.llm.listProviders().map(async ({ id, name }) => {
            try {
              const listed = await library(id)
              return listed.length ? [{ id, name, models: listed.map(model => ({
                id: model.id, name: model.name, description: model.description ?? model.id,
                inputModalities: model.inputModalities,
              })) }] : []
            } catch { headers.set('X-OpenVulcan-Partial', '1'); return [] }
          }))
          return Response.json(groups.flat(), { headers })
        }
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
          if (selection.action === 'speeds') {
            const options = await speeds?.(provider, model, request.signal)
            return Response.json(options ?? null, { headers: { 'Cache-Control': 'no-store' } })
          }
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
