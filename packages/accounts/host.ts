import type { Context } from '@deepseek-ai/cordis'
import type { Provider } from '@earendil-works/pi-ai'
import { normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import { isEnabled, type Visibility } from '../core/catalog.ts'
import type { PlanAccount } from '../provider-chatgpt/account.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import { object } from '../provider-chatgpt/protocol.ts'
import { goSupplementId, accountPath, usagePath, type AccountDirectory } from './contracts.ts'
import type { Catalog } from '../model-catalog/runtime.ts'
import { accountUsage, UsageLoginRequired } from './usage.ts'
import { linkedGoStore, nativeAccount, sources, type Source } from './native.ts'
import { ProviderLogin } from './login.ts'
import { platformId, platformKey, type PlatformLogin } from './deepseek.ts'
import { accountRecords, add, isolated, label, planKey, remove, rename, setOriginalName, type Profile } from './store.ts'

interface Mounted {
  profile: Profile
  snapshot: string
  plan?: PlanAccount
  platform?: PlatformLogin
  provider?: Provider
  dispose(): void
}

export function installAccounts(ctx: Context, catalog: Catalog, mountPlan: (row: Profile) => { plan: PlanAccount; dispose(): void },
  flags: () => Visibility) {
  const mounted = new Map<string, Mounted>()
  const login = new ProviderLogin()
  const store = ctx.credentials
  let disposed = false
  const notify = (id: string) => { if (!disposed) ctx.emit('llm/models-updated', id) }
  function unmount(id: string) {
    if (login.challenge?.id === id) login.cancel()
    const item = mounted.get(id)
    mounted.delete(id)
    item?.dispose()
  }
  function mount(row: Profile, source: Source) {
    if (source.binding !== row.binding || disposed) return
    const snapshot = JSON.stringify([source.config, source.gateway, source.supplement, source.reference, row.binding])
    const previous = mounted.get(row.id)
    if (previous?.snapshot === snapshot) {
      if (previous.profile.label !== row.label) {
        previous.profile.label = row.label
        notify(row.id)
      }
      return
    }
    unmount(row.id)
    if (row.provider === planId) {
      mounted.set(row.id, { profile: row, snapshot, ...mountPlan(row) })
      return
    }
    if (source.gateway?.models.length === 0) {
      mounted.set(row.id, { profile: row, snapshot, dispose() {} })
      return
    }
    const life = new AbortController()
    try {
      const { adapter, provider, platform } = nativeAccount(ctx, row, source,
        row.id === goSupplementId ? linkedGoStore(ctx, source) : isolated(store, row), life.signal)
      adapter.providerInfo = () => ({ id: row.id, name: source.name + ' · ' + row.label })
      if (source.managed) {
        const listing = adapter.listModels.bind(adapter)
        adapter.listModels = async id => {
          const models = await listing(id)
          const visible = flags()
          return models.filter(model => isEnabled(visible, row.id + '/' + model.id))
        }
      }
      const unregister = ctx.llm.registerAdapter([row.id], adapter)
      mounted.set(row.id, { profile: row, snapshot, provider, platform, dispose() { life.abort(); unregister() } })
    } catch (error) { life.abort(); throw error }
  }

  function reconcile(rows: Profile[], available: Source[]) {
    const go = available.find(s => s.id === 'opencode-go')
    if (go?.supplement && !available.some(s => s.id === goSupplementId)) {
      try {
        mount({ id: goSupplementId, provider: go.id, label: 'OpenVulcan', binding: go.binding },
          { ...go, gateway: go.supplement })
      } catch { unmount(goSupplementId); ctx.logger.warn('Cannot mount the OpenCode Go supplement.') }
    } else unmount(goSupplementId)
    for (const id of mounted.keys()) if (id !== goSupplementId && !rows.some(row => row.id === id)) unmount(id)
    for (const row of rows) {
      const source = available.find(s => s.id === row.provider && s.binding === row.binding)
      if (!source) { unmount(row.id); continue }
      try { mount(row, source) }
      catch { unmount(row.id) }
    }
  }

  async function command(body: Record<string, unknown>): Promise<AccountDirectory> {
    const available = sources(ctx, catalog)
    const { rows, names } = await accountRecords(store, available)
    if (disposed) throw new Error('Account service stopped.')
    reconcile(rows, available)
    if (body.action !== 'status' && !ctx.settings.writable) throw new Error('Read-only profile.')
    const target = rows.find(row => row.id === body.id)
    const name = (provider: string, except?: string) => {
      const text = label(body.label)
      const normalized = text.toLowerCase()
      if ((except !== provider && names.get(provider)?.toLowerCase() === normalized) ||
        rows.some(row => row.id !== except && row.provider === provider &&
          row.label.toLowerCase() === normalized)) throw new Error('Duplicate account name.')
      return text
    }
    switch (body.action) {
      case 'status': break
      case 'name-original': {
        const source = available.find(s => s.id === body.provider && s.binding === body.binding)
        if (!source || source.managed || body.id !== undefined || body.key !== undefined ||
          (names.get(source.id) ?? null) !== body.previous) throw new Error('Original account changed.')
        const next = await setOriginalName(store, source, body.label === null ? null : name(source.id, source.id))
        if (next) names.set(source.id, next)
        else names.delete(source.id)
        notify(source.id)
        break
      }
      case 'add': {
        const source = available.find(s => s.id === body.provider && s.binding === body.binding)
        if (!source || target) throw new Error('Unknown provider.')
        const value = typeof body.key === 'string' ? normalizeApiKey(body.key) : undefined
        if (value && (!source.key || !value.ok)) throw new Error('Invalid API key.')
        if (!value && source.id !== planId && !source.oauth && !source.interactive) throw new Error('Missing API key.')
        const row = await add(store, source.id, source.binding, name(source.id),
          value?.ok ? { type: 'api_key', key: value.value } : undefined)
        try { mount(row, source) }
        catch { await remove(store, row.id); throw new Error('Cannot mount account.') }
        rows.push(row)
        break
      }
      case 'rename': {
        if (!target) throw new Error('Unknown account.')
        const next = await rename(store, target, name(target.provider, target.id))
        rows.splice(rows.indexOf(target), 1, next)
        reconcile(rows, available)
        break
      }
      case 'remove': {
        if (!target) throw new Error('Unknown account.')
        const item = mounted.get(target.id)
        const plan = item?.plan
        if (target.provider === platformId) {
          if (item?.platform) await item.platform.signOut()
          else await store.deleteRecord(platformKey(target.id))
        }
        if (plan) {
          await plan.command('disconnect')
          await store.deleteRecord(planKey(target.id))
        }
        unmount(target.id)
        await remove(store, target.id)
        rows.splice(rows.indexOf(target), 1)
        break
      }
      case 'login': {
        const route = target && mounted.get(target.id)
        const source = available.find(s => s.id === target?.provider)
        if (target && route?.platform && body.method === 'platform') {
          login.platform(target.id, route.platform, () => notify(target.id))
          break
        }
        if (!target || !route?.provider || !source || !(body.method === 'oauth' ? source.oauth
          : body.method === 'api_key' && source.interactive)) throw new Error('Unsupported login.')
        login.start(target.id, route.provider, isolated(store, target),
          body.method === 'oauth' ? 'oauth' : 'api_key', () => notify(target.id))
        break
      }
      case 'answer': {
        if (!target) throw new Error('Unknown account.')
        login.answer(target.id, body.step, body.input)
        break
      }
      case 'cancel': login.cancel(); break
      default: throw new Error('Unknown operation.')
    }
    return {
      sources: available.map(({ gateway, supplement: _, config: _config, reference: _ref, environment: _env, ...source }) =>
        ({ ...source, models: gateway?.models.map(({ id, name }) => ({ id, name })), originalLabel: names.get(source.id) })),
      accounts: await Promise.all(rows.map(async row => {
        const item = mounted.get(row.id)
        const ready = !!item && (item.plan ? !!item.plan.subject : item.platform
          ? !!(await store.describeRecord(platformKey(row.id))).configured : !!(await isolated(store, row).read(row.id)))
        return { id: row.id, provider: row.provider, label: row.label, ready, blocked: !item }
      })),
      challenge: login.challenge, failed: login.failed,
    }
  }

  let tail = Promise.resolve()
  const enqueue = (body: Record<string, unknown>) => {
    const result = tail.then(() => command(body))
    tail = result.then(() => {}, () => {})
    return result
  }
  const refresh = () => { void enqueue({ action: 'status' }).catch(() => ctx.logger.warn('Cannot load OpenVulcan accounts.')) }
  let lastVisibility = JSON.stringify(flags())
  ctx.on('loader/volatile-update', () => {
    const visibility = JSON.stringify(flags())
    if (visibility !== lastVisibility) {
      lastVisibility = visibility
      for (const item of mounted.values()) if (item.provider && !item.plan) notify(item.profile.id)
    }
    if (mounted.size) reconcile([...mounted.values()].filter(item => item.profile.id !== goSupplementId).map(item => item.profile), sources(ctx, catalog))
  })
  ctx.effect(() => () => {
    disposed = true
    login.cancel()
    for (const id of mounted.keys()) unmount(id)
  }, 'OpenVulcan accounts')
  ctx.inject(['connection'], child => {
    child.effect(() => child.connection.fetch.register({
      path: usagePath, methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        const headers = { 'Cache-Control': 'no-store' }
        if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403, headers })
        const id = request.headers.get('x-openvulcan-account')
        if (!id) return new Response(null, { status: 400, headers })
        const item = mounted.get(id)
        const route = () => sources(ctx, catalog).find(s => s.id === (item?.profile.provider ?? id))
        const source = route()
        if (!source?.usage || (source.managed && !item) || (item && item.profile.binding !== source.binding)) {
          return new Response(null, { status: 409, headers })
        }
        try {
          const quota = await accountUsage(store, source, id === goSupplementId ? undefined : item?.profile, request.signal)
          const live = route()
          if (disposed || mounted.get(id) !== item || live?.binding !== source.binding || live.usage !== source.usage
            || live.reference !== source.reference) return new Response(null, { status: 409, headers })
          return Response.json(quota, { headers })
        } catch (error) {
          return new Response(null, { status: error instanceof UsageLoginRequired ? 401 : 502, headers })
        }
      },
    }))
    child.effect(() => child.connection.fetch.register({
      path: accountPath, methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
        const headers = { 'Cache-Control': 'no-store' }
        try {
          const body = await request.json()
          if (!object(body)) throw new Error('Invalid account operation.')
          return Response.json(await enqueue(body), { headers })
        } catch { return new Response(null, { status: 409, headers }) }
      },
    }))
  })
  refresh()
  return {
    refresh,
    lookup: (id: string) => mounted.get(id)?.plan,
    plans: () => [...mounted.values()].flatMap(item => item.plan ? [item.plan] : []),
  }
}
