import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type { Catalog } from '../model-catalog/runtime.ts'
import type { Visibility } from '../core/catalog.ts'
import type { WindowPreferences } from './windows.ts'
import { PlanAccount } from './account.ts'
import { PlanAdapter, planListing, supported } from './adapter.ts'
import { installPressure, sessionLimit } from '../harness/pressure.ts'
import { installInline } from './inline.ts'
import { actions, planId, route } from './contracts.ts'
import { installAccounts } from '../accounts/host.ts'
import { planKey } from '../accounts/store.ts'
import { speeds } from './speed.ts'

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
  const planLimit = (session: string | undefined, model: string, window: number) =>
    (session && sessionLimit(ctx, session, planId + '/' + model, window)) || threshold()
  const adapter = new PlanAdapter(ctx, account, flags, windows, planLimit)
  const other = installAccounts(ctx, catalog, (row, firstGrant) => {
    let version = 0
    const plan = new PlanAccount(ctx.credentials, supported, () => {
      if (plan.generation !== version) {
        version = plan.generation
        secondary.turns.clear()
      }
      ctx.emit('llm/models-updated', row.id)
    }, catalog, planKey(row.id), firstGrant)
    const secondary = new PlanAdapter(ctx, plan, flags, windows, planLimit, row.id, 'ChatGPT · ' + row.label)
    secondary.providerInfo = () => ({ id: row.id, name: 'ChatGPT · ' + row.label })
    let unregister: (() => void) | undefined
    return { plan, activate() { unregister = ctx.llm.registerAdapter([row.id], secondary) },
      dispose() { plan.dispose(); unregister?.() } }
  }, flags)
  installPressure(ctx, other.service)
  installInline(ctx, id => (id === planId ? account : other.lookup(id))?.subject)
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
          const id = request.headers.get('x-openvulcan-account')
          const owner = request.headers.get('x-openvulcan-login-owner') ?? undefined
          const selected = id === null ? account : other.lookup(id) ??
            (action === 'status' || action === 'cancel' ? other.pendingPlan(id, owner) : undefined)
          if (!selected || (id !== null && action !== 'status' && !ctx.settings.writable)) return new Response(null, { status: 409, headers })
          try {
            const status = await selected.command(action, request.headers.get('x-openvulcan-registration') ?? undefined,
              owner, request.headers.get('x-openvulcan-language') ?? undefined)
            if (id && !status.pending && !status.signedIn) other.releasePlan(id)
            return Response.json({ ...status, models: status.models.map(planListing) }, { headers })
          }
          catch { return new Response(null, { status: 409, headers }) }
        },
      }))
    }
  })
  function refresh() {
    other.refresh()
    for (const plan of [account, ...other.plans()]) {
      if (plan.subject) void plan.command('refresh').catch(() => ctx.logger.warn('ChatGPT catalog refresh unavailable.'))
    }
  }
  return { refresh, service: other.service, async speeds(id: string, model: string, signal: AbortSignal) {
    const current = id === planId ? account : other.lookup(id)
    if (!current) return other.speeds(id, model, signal)
    const spec = current.models.find(m => m.id === model)
    if (current.subject && spec) return speeds(current.subject, spec.tiers)
  } }
}
