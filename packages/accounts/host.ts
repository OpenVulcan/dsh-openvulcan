import type { Context } from '@deepseek-ai/cordis'
import type { Credential, Provider } from '@earendil-works/pi-ai'
import { credentialKey, normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import { isEnabled, type Visibility } from '../core/catalog.ts'
import { planListing } from '../provider-chatgpt/adapter.ts'
import { loginLifetime, type PlanAccount } from '../provider-chatgpt/account.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import { object } from '../provider-chatgpt/protocol.ts'
import { canOmitName, codexId, goSupplementId, supplementOwners, accountPath, usagePath, platformUsage, qwenPersonal, qwenUsage, signInMethod, type AccountDirectory } from './contracts.ts'
import type { Catalog } from '../model-catalog/runtime.ts'
import { accountUsage, qwenBinding, UsageLoginRequired } from './usage.ts'
import { authorizeQwen, queryQwen, qwenKey, QwenGrantExpired, QwenPlanMissing, QwenUsage } from './qianwen.ts'
import { designDirectory, designMediaModels } from './design-directory.ts'
import { designGranted, designInputs } from './open-design.ts'
import { installAttachmentInput } from './attachment-input.ts'
import { withLimits } from './services.ts'
import { accountProfile, linkedNativeStore, nativeAccount, sources, type Source } from './native.ts'
import { ProviderLogin } from './login.ts'
import { platformId, platformKey, platformQuota, type PlatformLogin } from './deepseek.ts'
import { accountRecords, isolated, label, newProfile, planKey, remove, rename, saveNew, setOriginalName, type Profile } from './store.ts'
import { studioId, studioWorkspace } from './studio.ts'
import { codexSpeeds, installCodexSpeed } from './codex-speed.ts'

interface Mounted {
  profile: Profile
  snapshot: string
  plan?: PlanAccount
  directory?: ReturnType<typeof nativeAccount>['directory']
  platform?: PlatformLogin
  provider?: Provider
  dispose(): void
}

interface PlanRoute { plan: PlanAccount; activate(): void; dispose(): void }

export function installAccounts(ctx: Context, catalog: Catalog, mountPlan: (row: Profile, firstGrant?: () => Promise<void>) => PlanRoute,
  flags: () => Visibility, primary: PlanAccount) {
  const mounted = new Map<string, Mounted>()
  installAttachmentInput(ctx)
  const nativeSpeed = installCodexSpeed(ctx)
  const pending = new Map<string, { owner: string; route: PlanRoute; timer: NodeJS.Timeout }>()
  function release(id: string, keep = false) {
    const draft = pending.get(id)
    if (!draft) return
    clearTimeout(draft.timer)
    pending.delete(id)
    if (!keep) draft.route.dispose()
  }
  const login = new ProviderLogin()
  const store = ctx.credentials
  const qwen = new QwenUsage(store)
  async function unlinkUsage(id: string) {
    if (login.challenge?.usage && login.challenge.id === id) login.cancel()
    if (login.usageFailure?.id === id) login.usageFailure = undefined
    await store.deleteRecord(qwenKey(id))
  }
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
    if (source.gateway || source.supplement) {
      const limits = ctx.openvulcanControl.serviceLimits.get()
      source = { ...source, gateway: source.gateway && withLimits(source.gateway, limits),
        supplement: source.supplement && withLimits(source.supplement, limits) }
    }
    const snapshot = JSON.stringify([source.config, source.gateway, source.supplement, source.reference, row.binding, row.workspaceId])
    const previous = mounted.get(row.id)
    if (previous?.snapshot === snapshot) {
      if (previous.profile.label !== row.label || previous.profile.unnamed !== row.unnamed) {
        previous.profile.label = row.label
        previous.profile.unnamed = row.unnamed
        notify(row.id)
      }
      return
    }
    if (previous) unmount(row.id)
    if (row.provider === planId) {
      const route = pending.get(row.id)?.route ?? mountPlan(row)
      try { route.activate() }
      catch (error) { route.dispose(); throw error }
      mounted.set(row.id, { profile: row, snapshot, ...route })
      release(row.id, true)
      return
    }
    if (source.gateway?.models.length === 0) {
      mounted.set(row.id, { profile: row, snapshot, dispose() {} })
      return
    }
    const life = new AbortController()
    try {
      const { adapter, provider, platform, directory } = nativeAccount(ctx, row, source,
        supplementOwners.get(row.id) === row.provider ? linkedNativeStore(ctx, source) : isolated(store, row), life.signal,
        source.gateway?.owner === 'open-design' ? async () => (await designDirectory(store, row, designMediaModels(catalog))).grants : undefined)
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
      mounted.set(row.id, { profile: row, snapshot, provider, platform, directory, dispose() { life.abort(); unregister() } })
    } catch (error) { life.abort(); throw error }
  }

  let independentGo = false
  function reconcile(rows: Profile[], available: Source[]) {
    const byId = new Map(available.map(s => [s.id, s]))
    independentGo = byId.has(goSupplementId)
    for (const [id, owner] of supplementOwners) {
      const source = byId.get(owner)
      if (!source?.hasProfile || !source.supplement || byId.has(id)) {
        unmount(id)
        continue
      }
      try {
        mount({ id, provider: owner, label: 'OpenVulcan', binding: source.binding },
          { ...source, gateway: source.supplement })
      } catch { unmount(id); ctx.logger.warn('Cannot mount native model supplement for ' + owner + '.') }
    }
    for (const id of mounted.keys()) if (!supplementOwners.has(id) && !rows.some(row => row.id === id)) unmount(id)
    for (const row of rows) {
      const source = available.find(s => s.id === row.provider && s.binding === row.binding)
      if (!source) { unmount(row.id); continue }
      try { mount(row, source) }
      catch { unmount(row.id) }
    }
  }

  function uniqueName(rows: Profile[], names: Map<string, string>, provider: string, value: unknown, except?: string) {
    const text = label(value)
    const normalized = text.toLowerCase()
    if ((except !== provider && names.get(provider)?.toLowerCase() === normalized) ||
      rows.some(row => row.id !== except && row.provider === provider &&
        row.label.toLowerCase() === normalized)) throw new Error('Duplicate account name.')
    return text
  }

  async function command(body: Record<string, unknown>): Promise<AccountDirectory> {
    let pendingPlan: AccountDirectory['pendingPlan']
    const available = sources(ctx, catalog)
    const { rows, names, native } = await accountRecords(store, available)
    const ownsRecord = (source: Pick<Source, 'id' | 'reference' | 'managed'>) => native.has(source.id) && source.reference === undefined &&
      !source.managed && source.id !== planId && source.id !== platformId && source.id !== 'deepseek-official'
    if (disposed) throw new Error('Account service stopped.')
    reconcile(rows, available)
    if (body.action !== 'status' && !ctx.settings.writable) throw new Error('Read-only profile.')
    const target = rows.find(row => row.id === body.id)
    const name = (provider: string, except?: string) => uniqueName(rows, names, provider, body.label, except)
    // Keep a nonempty stored label for older clients. Only the marker identifies an unnamed account.
    // 旧客户端要求存储名称非空。用标记区分未命名账号，不依赖界面语言。
    const optionalName = (provider: string, except?: string) => {
      if (body.label !== null) return name(provider, except)
      const source = available.find(s => s.id === provider)
      if (!source || !canOmitName({ ...source, originalLabel: names.get(provider) }, rows, except)) {
        throw new Error('Account name required.')
      }
      return uniqueName(rows, names, provider, 'Unnamed account', except)
    }
    switch (body.action) {
      case 'status': break
      case 'name-original': {
        const source = available.find(s => s.id === body.provider && s.binding === body.binding)
        if (!source || source.managed || body.id !== undefined || body.key !== undefined ||
          (names.get(source.id) ?? null) !== body.previous) throw new Error('Original account changed.')
        if (source.custom && body.label === null && !canOmitName(source, rows, source.id)) throw new Error('Account name required.')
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
        const method = signInMethod(source)
        if (body.method !== undefined && (!method || body.method !== method || value || login.challenge)) throw new Error('Invalid sign-in.')
        if (source.id === planId) {
          const owner = body.owner
          if (typeof owner !== 'string' || !/^[a-f0-9]{32}$/.test(owner)) throw new Error('Missing sign-in owner.')
          for (const [id, draft] of pending) {
            if (draft.owner !== owner) continue
            if (draft.route.plan.committing) throw new Error('Sign-in in progress.')
            release(id)
          }
          const row = newProfile(source.id, source.binding, name(source.id))
          // Keep the OAuth listener private until both identity and account name are confirmed.
          // 登录期间只保留临时授权监听，确认身份并复核名称后才公开账号。
          const route = mountPlan(row, () => serialize(async () => {
            const current = sources(ctx, catalog)
            const live = current.find(s => s.id === row.provider && s.binding === row.binding)
            const records = await accountRecords(store, current)
            if (!live || !pending.has(row.id) || disposed || !ctx.settings.writable) throw new Error('Login target changed.')
            uniqueName(records.rows, records.names, row.provider, row.label)
            await saveNew(store, row)
            try {
              if (disposed || !pending.has(row.id)) throw new Error('Login canceled.')
              mount(row, live)
            } catch (error) { await remove(store, row.id); throw error }
          }))
          try {
            const result = await route.plan.command('start', undefined, owner, typeof body.language === 'string' ? body.language : undefined)
            if (!result.authorizationUrl || disposed) throw new Error('Cannot start sign-in.')
            const timer = setTimeout(() => {
              if (!route.plan.committing) release(row.id)
            }, loginLifetime + 30_000)
            timer.unref()
            pending.set(row.id, { owner, route, timer })
            pendingPlan = { id: row.id, authorizationUrl: result.authorizationUrl }
          } catch (error) { route.dispose(); throw error }
          break
        }
        if (method && body.method === method) {
          // Wait outside the command queue. Recheck the binding and name before a single credential write.
          // 授权等待不占用命令队列，写入账号和凭据前重新确认入口及名称。
          const row = newProfile(source.id, source.binding, name(source.id))
          const save = (auth: Credential | undefined, signal: AbortSignal) => serialize(async () => {
            signal.throwIfAborted()
            const current = sources(ctx, catalog)
            const live = current.find(s => s.id === row.provider && s.binding === row.binding &&
              signInMethod(s) === method && s.deviceLogin === source.deviceLogin)
            if (!live || disposed || !ctx.settings.writable) throw new Error('Login target changed.')
            const records = await accountRecords(store, current)
            uniqueName(records.rows, records.names, row.provider, row.label)
            await saveNew(store, row, auth, signal)
            try {
              signal.throwIfAborted()
              if (disposed) throw new Error('Account service stopped.')
              mount(row, live)
            }
            catch { await remove(store, row.id); throw new Error('Cannot mount account.') }
          })
          const changed = () => notify(row.id)
          if (method === 'platform') login.addPlatform(row, store, signal => save(undefined, signal), changed)
          else if (source.deviceLogin) login.device(row, save, changed)
          else login.addProvider(row, accountProfile(source).piProvider!, method, save, changed)
          break
        }
        if (!value?.ok) throw new Error('Missing API key.')
        const row = newProfile(source.id, source.binding, optionalName(source.id))
        if (body.label === null) row.unnamed = true
        if (source.gateway?.owner === studioId) row.workspaceId = studioWorkspace(body.workspaceId)
        await saveNew(store, row, { type: 'api_key', key: value.value })
        try { mount(row, source) }
        catch { unmount(row.id); await remove(store, row.id); throw new Error('Cannot mount account.') }
        rows.push(row)
        break
      }
      case 'remove-native': {
        const source = available.find(s => s.id === body.provider && s.binding === body.binding)
        if (!source || !ownsRecord(source)) throw new Error('No removable provider sign-in.')
        if (source.id === qwenUsage.providerId) await unlinkUsage(source.id)
        await store.deleteRecord(credentialKey('llm-pi-ai', source.id))
        native.delete(source.id)
        notify(source.id)
        break
      }
      case 'replace-key': {
        const source = available.find(s => s.id === target?.provider && s.binding === target.binding)
        const value = typeof body.key === 'string' && normalizeApiKey(body.key)
        if (!target || !source?.key || !value || !value.ok || !mounted.has(target.id) ||
          login.challenge?.id === target.id) throw new Error('Cannot change API key.')
        await isolated(store, target).modify(target.id, async auth => {
          if (auth && auth.type !== 'api_key') throw new Error('Cannot replace a sign-in with a key.')
          return { type: 'api_key', key: value.value }
        })
        if (target.provider === qwenUsage.providerId) await unlinkUsage(target.id)
        mounted.get(target.id)?.directory?.reset()
        notify(target.id)
        break
      }
      case 'rename': {
        if (!target) throw new Error('Unknown account.')
        const next = await rename(store, target, optionalName(target.provider, target.id), body.label === null)
        rows.splice(rows.indexOf(target), 1, next)
        reconcile(rows, available)
        break
      }
      case 'remove': {
        if (!target) throw new Error('Unknown account.')
        if (target.provider === qwenUsage.providerId) await unlinkUsage(target.id)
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
      case 'usage-login':
      case 'usage-disconnect': {
        const source = available.find(s => s.id === (target?.provider ?? body.id))
        if (!source || !qwenPersonal(source) || source.binding !== body.binding ||
          (target && (!mounted.has(target.id) || target.binding !== source.binding))) throw new Error('Invalid usage account.')
        const id = target?.id ?? source.id
        if (body.action === 'usage-disconnect') {
          await unlinkUsage(id)
          break
        }
        const account = target && mounted.get(id)
        login.usage(id, () => notify(id), async (signal, present) => {
          const binding = await qwenBinding(store, source, target, signal)
          const grant = await authorizeQwen(signal, present)
          signal.throwIfAborted()
          const quota = await queryQwen(grant, signal)
          await serialize(async () => {
            signal.throwIfAborted()
            const live = sources(ctx, catalog).find(s => s.id === source.id)
            if (disposed || !ctx.settings.writable || !live || (target && mounted.get(id) !== account)
              || live.reference !== source.reference || await qwenBinding(store, live, target, signal) !== binding) {
              throw new Error('Usage account changed.')
            }
            await qwen.save(id, binding, grant, quota, signal)
          })
        })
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
        if (source.deviceLogin && (await isolated(store, target).read(target.id))?.type === 'api_key') {
          throw new Error('Add a separate account for device login.')
        }
        login.start(target.id, route.provider, isolated(store, target),
          body.method === 'oauth' ? 'oauth' : 'api_key', () => notify(target.id))
        break
      }
      case 'answer': {
        if (typeof body.id !== 'string') throw new Error('Unknown account.')
        login.answer(body.id, body.step, body.input)
        break
      }
      case 'cancel':
        if (body.id !== undefined && body.id !== login.challenge?.id) throw new Error('Login changed.')
        login.cancel()
        break
      default: throw new Error('Unknown operation.')
    }
    return {
      sources: available.map(({ gateway, supplement, automaticCatalog: _automatic, legacyBinding: _legacy, config: _config, mediaBase: _base, reference: _ref, environment: _env, ...source }) =>
        ({ ...source,
          credits: gateway?.credits,
          usage: source.id === platformId ? platformUsage : qwenPersonal(source) ? qwenUsage : source.usage,
          modelLimits: (gateway ?? supplement) && Object.fromEntries((gateway ?? supplement)!.models.map(m =>
            [m.id, { contextWindow: m.maxContextWindow, maxTokens: m.maxOutputTokens, api: m.api }])),
          models: gateway?.models.map(({ id, name, input }) => ({ id, name, inputModalities: input })), originalLabel: names.get(source.id),
          nativeCredential: ownsRecord({ ...source, reference: _ref }) || undefined })),
      accounts: await Promise.all(rows.map(async row => {
        const item = mounted.get(row.id)
        const auth = item && !item.plan && !item.platform ? await isolated(store, row).read(row.id) : undefined
        const ready = !!item && (item.plan ? !!item.plan.subject : item.platform
          ? !!(await store.describeRecord(platformKey(row.id))).configured : !!auth)
        const planModels = item?.plan?.models.map(planListing)
        // Detection already has the live catalog. Account labels do not require another gateway lookup.
        // 检测页使用宿主模型目录，读取账号名称时无需再向网关查询模型。
        const design = body.action === 'status' && body.routesOnly === true ? undefined : available.find(s => s.id === row.provider)?.gateway
        const snapshot = design?.owner === 'open-design' && ready
          ? await designDirectory(store, row, designMediaModels(catalog)).catch(() => undefined) : undefined
        const offered = snapshot?.grants
        return { id: row.id, provider: row.provider, label: row.label, unnamed: row.unnamed, workspaceId: row.workspaceId,
          ...(design?.owner === 'open-design' && {
            offeredModels: design.models.filter(m => designGranted(offered, m.id, 'chat')).map(m => m.id),
            directInputs: Object.fromEntries(design.models.map(m => [m.id, designInputs(offered, m)])),
            listingFailed: ready && !offered,
          }),
          ready, blocked: !item, planModels, hasKey: auth?.type === 'api_key' }
      })),
      pendingPlan, challenge: login.challenge, failed: login.failed, usageFailure: login.usageFailure,
    }
  }

  let tail = Promise.resolve()
  function serialize<T>(operation: () => Promise<T>) {
    const result = tail.then(operation)
    tail = result.then(() => {}, () => {})
    return result
  }
  const enqueue = (body: Record<string, unknown>) => serialize(() => command(body))
  const refresh = () => { void enqueue({ action: 'status' }).catch(() => ctx.logger.warn('Cannot load OpenVulcan accounts.')) }
  let lastVisibility = JSON.stringify(flags())
  ctx.on('loader/volatile-update', () => {
    const visibility = JSON.stringify(flags())
    if (visibility !== lastVisibility) {
      lastVisibility = visibility
      for (const item of mounted.values()) if (item.provider && !item.plan) notify(item.profile.id)
    }
    reconcile([...mounted.values()].filter(item => !supplementOwners.has(item.profile.id)).map(item => item.profile), sources(ctx, catalog))
  })
  ctx.effect(() => () => {
    disposed = true
    login.cancel()
    for (const id of pending.keys()) release(id)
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
        if (!source || (!source.usage && source.id !== platformId && !qwenPersonal(source)) || (source.managed && !item) || (item && item.profile.binding !== source.binding)) {
          return new Response(null, { status: 409, headers })
        }
        try {
          const account = source.id === platformId && !item ? ctx.get('deepseekAccount') : undefined
          const profile = supplementOwners.has(id) ? undefined : item?.profile
          const quota = qwenPersonal(source)
            ? await qwen.read(profile?.id ?? source.id, () => qwenBinding(store, source, profile, request.signal), request.signal)
            : source.id !== platformId ? await accountUsage(store, source, profile, request.signal)
              : item ? await item.platform?.quota() : account && await platformQuota(account)
          if (!quota) throw new UsageLoginRequired()
          const live = route()
          if (disposed || mounted.get(id) !== item || live?.binding !== source.binding || live.usage !== source.usage
            || live.reference !== source.reference) return new Response(null, { status: 409, headers })
          return Response.json(quota, { headers })
        } catch (error) {
          return new Response(null, { status: error instanceof UsageLoginRequired ? 401 :
            error instanceof QwenGrantExpired ? 403 : error instanceof QwenPlanMissing ? 422 : 502, headers })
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
          if (body.action === 'refresh-models') {
            if (!ctx.settings.writable) throw new Error('Read-only profile.')
            // Do not hold the account command queue during provider I/O.
            // 人工刷新不占用账号命令队列，其他页面仍能读取本地账号。
            const sourcesById = new Map(sources(ctx, catalog).map(source => [source.id, source]))
            const plans = [primary, ...[...mounted.values()].flatMap(item => item.plan ? [item.plan] : [])]
            const results = await Promise.allSettled([
              ...[...mounted.values()].flatMap(item => item.directory ? [item.directory.refresh()] : []),
              ...plans.filter(plan => plan.subject).map(async plan => !(await plan.command('refresh')).problem),
              ...[...mounted.values()].filter(item => sourcesById.get(item.profile.provider)?.gateway?.owner === 'open-design')
                .map(async item => {
                  const result = await designDirectory(store, item.profile, designMediaModels(catalog), true)
                  if (mounted.get(item.profile.id) === item) notify(item.profile.id)
                  return !!result.grants && !result.failed
                }),
            ])
            return Response.json({ failed: results.some(r => r.status === 'rejected' || !r.value) }, { headers })
          }
          return Response.json(await enqueue(body), { headers })
        } catch { return new Response(null, { status: 409, headers }) }
      },
    }))
  })
  refresh()
  return {
    refresh,
    service: (id: string) => mounted.get(id)?.profile.provider ??
      (id === goSupplementId && !independentGo ? 'opencode-go' : id),
    async speeds(id: string, model: string, signal: AbortSignal) {
      const profile = mounted.get(id)?.profile
      if ((profile?.provider ?? id) !== codexId || (!profile && !nativeSpeed())) return
      const source = sources(ctx, catalog).find(s => s.id === codexId)
      if (source?.usage?.protocol !== 'codex.v1' || (profile && profile.binding !== source.binding)) return
      return codexSpeeds(ctx, profile, model, signal)
    },
    lookup: (id: string) => mounted.get(id)?.plan,
    pendingPlan(id: string, owner: string | undefined) {
      const draft = pending.get(id)
      return draft && draft.owner === owner ? draft.route.plan : undefined
    },
    releasePlan: (id: string) => release(id),
    plans: () => [...mounted.values()].flatMap(item => item.plan ? [item.plan] : []),
  }
}
