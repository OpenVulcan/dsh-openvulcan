import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { Catalog } from '../model-catalog/runtime.ts'
import type { Visibility } from '../core/catalog.ts'
import type { WindowPreferences } from './windows.ts'
import { PlanAccount } from './account.ts'
import { PlanAdapter, supported } from './adapter.ts'
import { installInline } from './inline.ts'
import { actions, planId, route } from './contracts.ts'

export function installPlan(ctx: Context, flags: () => Visibility, windows: () => WindowPreferences, catalog: Catalog,
  threshold: () => number) {
  const invalidate = () => ctx.emit('llm/models-updated', planId)
  let generation = 0
  const account = new PlanAccount(ctx.credentials, supported, () => {
    if (generation !== account.generation) {
      generation = account.generation
      adapter.turns.clear()
    }
    invalidate()
  }, catalog)
  const adapter = new PlanAdapter(ctx, account, flags, windows, threshold)
  installInline(ctx, () => account.subject)
  ctx.llm.registerAdapter([planId], adapter)
  ctx.effect(() => () => account.dispose(), 'OpenVulcan ChatGPT')
  ctx.on('loader/volatile-update', invalidate)
  ctx.inject(['connection'], child => {
    for (const action of actions) {
      child.effect(() => child.connection.fetch.register({
        path: route + action, methods: ['POST'], requestBody: 'buffered',
        async fetch(request) {
          if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
          const headers = { 'Cache-Control': 'no-store' }
          try { return Response.json(await account.command(action, request.headers.get('x-openvulcan-registration') ?? undefined), { headers }) }
          catch { return new Response(null, { status: 409, headers }) }
        },
      }))
    }
  })
}
