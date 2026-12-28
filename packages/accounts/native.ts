import { createHash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, credentialRef, isCredentialRefName } from '@deepseek-ai/dsh-credentials'
import type { CredentialStore, Provider } from '@earendil-works/pi-ai'
import { builtinProviders } from '@earendil-works/pi-ai/providers/all'
import { PiAiAdapter, type PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { APP_IDENTITY, LlmError, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import { getOrCreateAnonymousUserId } from '@deepseek-ai/dsh-anonymous-user-id'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { DeepSeekAdapter, catalogModelInfo, isBuiltInCatalog, modelListingURL, PUBLIC_BASE_URL,
  refuseListedModel, requestModelListing, resolveAdapterOptions, resolveListedCatalog, ModelListingCache,
  resolveListingTiming, type ModelOverride, type ModelListingOptions, type Options, type ListingView } from '@deepseek-ai/dsh-llm-deepseek'
import { object } from '../provider-chatgpt/protocol.ts'
import { planId, planName } from '../provider-chatgpt/contracts.ts'
import { isStepPlan, type AccountSource } from './contracts.ts'
import { tokenPlanRegion, type Catalog, type UsageSpec } from '../model-catalog/runtime.ts'
import type { Profile } from './store.ts'
import { isMiniMax, miniMaxLogin } from './minimax.ts'
import { localAuth } from './login.ts'
import { compileGateway, gateways, type Gateway } from './services.ts'
import { resolveProfiles } from './resolver.mjs'
import { officialId, platformId, PlatformLogin } from './deepseek.ts'

const builtins = new Map(builtinProviders().map(provider => [provider.id as string, provider]))
export interface Source extends AccountSource {
  usage?: UsageSpec
  gateway?: Gateway
  supplement?: Gateway
  legacyBinding?: string
  config: PiAiProviderProfile
  mediaBase?: string
  reference?: string
  environment?: string
}
function fingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

export function sources(ctx: Context, catalog?: Pick<Catalog, 'info'>): Source[] {
  const docs = catalog?.info().providers
  const queries = new Map(docs?.flatMap(p =>
    p.installed?.usage?.map(rule => [rule.providerId, rule] as const) ?? []))
  const rows = ctx.llm.listConfigurableProviders()
  const settings = new Map(ctx.settings.describe().map(s => [String(s.ns), s.value]))
  const result: Source[] = [{ id: planId, name: planName, binding: planId, maintained: !!docs?.some(p => p.installed?.entries.some(e => e.binding.providerId === planId)),
    config: {}, key: false, oauth: false, interactive: false }]
  for (const route of rows) {
    const id = route.provider
    const deepseek = id === officialId || id === platformId
    if (route.error || (route.declared === undefined && !deepseek)) continue
    let value = settings.get(route.settingsNs)
    for (const segment of route.settingsPath) {
      value = object(value) && Object.hasOwn(value, segment) ? value[segment] : undefined
    }
    if (value === undefined && route.declared !== false) continue
    if (value !== undefined && !object(value)) continue
    const config = { ...value } as PiAiProviderProfile
    const reference = config.apiKeyEnv
    delete config.apiKeyEnv
    if (config.headers && Object.keys(config.headers).some(key => /authorization|cookie|api[-_]?key|token|secret/i.test(key))) continue
    const native = builtins.get(id)
    if (route.declared === false && !native) continue
    if (route.declared && (!config.api || !config.baseURL)) continue
    if (deepseek) config.baseURL ??= launchEnvironmentOf(ctx)?.get('DEEPSEEK_BASE_URL')?.value ?? PUBLIC_BASE_URL
    const url = config.baseURL ?? route.defaultBaseURL ?? native?.baseUrl
    let endpoint: string | undefined
    if (url) {
      const target = URL.parse(url)
      if (!target || target.username || target.password || !['https:', 'http:'].includes(target.protocol)) continue
      endpoint = target.origin
      if (id === platformId && endpoint !== new URL(PUBLIC_BASE_URL).origin) continue
    }
    // DSH materializes {} for headers on configured native routes. Removing that profile
    // must not invalidate extra accounts. Accept the prior absent-header hash only for this exact route.
    // 原生配置会补出空请求头。移除配置时附加账号仍绑定同一路由，只兼容该路由原先未设置请求头的指纹。
    const routeKey = [id, route.declared, url, config.api]
    const emptyHeaders = route.declared === false && !Object.keys(config.headers ?? {}).length
    const binding = fingerprint([...routeKey, emptyHeaders ? {} : config.headers])
    const legacyBinding = emptyHeaders ? fingerprint([...routeKey, undefined]) : undefined
    const auth = native?.auth
    const name = route.displayName === id && native?.name ? native.name : route.displayName
    const official = id === officialId ? url === PUBLIC_BASE_URL : route.declared === false && !!native
      && url === native.baseUrl && !route.baseURLEnv?.length
    const rule = queries.get(id)
    const usage = official && !config.api && !Object.keys(config.headers ?? {}).length
      && (rule?.protocol !== 'codex.v1' || (!!auth?.oauth && !config.baseURL && !reference)) ? rule : undefined
    const supplement = id === 'opencode-go' && official && !config.api && !config.models?.length &&
      !Object.keys(config.headers ?? {}).length && native ? goSupplement(docs?.find(p => p.id === 'opencode')
        ?.installed?.entries.find(e => e.protocol === 'pi-ai.v1' && e.binding.kind === 'native' &&
        e.binding.providerId === id)?.models ?? [], native) : undefined
    const deviceLogin = isMiniMax(id) && official && !config.api && !Object.keys(config.headers ?? {}).length
    const tokenPlan = official && tokenPlanRegion(id) && !config.api && !Object.keys(config.headers ?? {}).length
    result.push({ id, name, endpoint, binding, config, usage, reference, supplement, legacyBinding,
      tokenPlan: tokenPlan ? true : undefined,
      hasProfile: route.declared === false ? value !== undefined : undefined,
      maintained: official && !config.api && (tokenPlan || !config.models?.length) && !!docs?.some(p => p.installed?.entries.some(e =>
        e.binding.kind === 'native' && e.binding.providerId === id)) || undefined,
      mediaBase: config.baseURL || !route.baseURLEnv?.length ? url : undefined,
      usageNamespace: usage ? route.settingsNs : undefined,
      environment: id === officialId ? 'DEEPSEEK_API_KEY' : route.nativeAuth?.env[0],
      key: id !== platformId && (!!auth?.apiKey || !native), interactive: id === platformId || !!auth?.apiKey?.login,
      deviceLogin: deviceLogin || undefined, oauth: deviceLogin || !!auth?.oauth && id !== 'openai' && !config.baseURL && !config.api })
  }
  if (catalog) for (const gateway of gateways(catalog)) {
    const { id, name, baseURL } = gateway
    if (rows.some(r => r.provider === id)) continue
    const oauth = id === 'open-design-account'
    result.push({ id, name, config: {}, gateway, managed: true, endpoint: new URL(baseURL).origin,
      binding: fingerprint(['service', id, baseURL]), usage: queries.get(id), key: !oauth, oauth: oauth || isStepPlan(id),
      deviceLogin: isStepPlan(id) || undefined, maintained: true, interactive: false })
  }
  return result
}

// The mixed Go catalog cannot accept a missing model through DSH's single-protocol override.
// Supply only missing IDs and keep the original credential address, including on removal.
// 混合协议目录无法写入未知模型，只补宿主缺失项，凭据始终从当前原生账号获取。
export function goSupplement(models: Gateway['models'], native: Provider): Gateway | undefined {
  const known = new Set(native.getModels().map(m => m.id))
  const missing = models.filter(m => !known.has(m.id))
  if (!missing.length) return
  return { owner: 'opencode', id: 'opencode-go', name: 'OpenCode Go',
    baseURL: 'https://opencode.ai/inference/go', apis: ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'],
    models: missing }
}

export function linkedGoStore(ctx: Context, original: Source): CredentialStore {
  async function unavailable(): Promise<never> { throw new Error('Manage credentials on the native Go provider.') }
  return { list: async () => [], modify: unavailable, delete: unavailable,
    async read() {
      const live = sources(ctx).find(s => s.id === 'opencode-go')
      if (!live?.hasProfile || live.binding !== original.binding || live.reference !== original.reference ||
          live.environment !== original.environment || live.config.models?.length) return
      const saved = !live.reference && await ctx.credentials.readRecord(credentialKey('llm-pi-ai', live.id))
      if (saved) return saved.kind === 'api-key' ? { type: 'api_key', key: saved.key } : undefined
      const ref = live.reference ?? live.environment
      if (!ref || !isCredentialRefName(ref)) return
      const key = (await ctx.credentials.resolve(credentialRef(ref)))?.value
      return key ? { type: 'api_key', key } : undefined
    },
  }
}

function attachmentOptions(ctx: Context) {
  type ImageResolver = NonNullable<ConstructorParameters<typeof PiAiAdapter>[0]['resolveImageAccess']>
  const resolveImageAccess: ImageResolver = (store, ref) => resolveImageAttachmentAccess(store,
    path => ctx.get('fs')?.processPathFromHostPath(path), ref)
  return { resolveAttachments: () => ctx.get('attachments'), resolveImageAccess }
}

export function accountProfile(source: Source) {
  const resolved = source.gateway ? compileGateway(source.gateway) : resolveProfiles({ [source.id]: source.config }).get(source.id)
  if (!resolved?.piProvider) throw new Error('Unavailable account profile.')
  return resolved
}

export function nativeAccount(ctx: Context, row: Profile, source: Source, store: CredentialStore, signal: AbortSignal) {
  const { id } = row
  const displayName = source.name + ' · ' + row.label
  async function requireCredential() {
    signal.throwIfAborted()
    const auth = await store.read(id)
    signal.throwIfAborted()
    if (!auth) throw new LlmError('Sign in to the selected account.', 'MISSING_CREDENTIAL')
    return auth
  }
  if (row.provider === officialId || row.provider === platformId) {
    const config = source.config as Options & ModelListingOptions & { modelOverrides?: Record<string, ModelOverride> }
    const connection = resolveAdapterOptions(config)
    const origin = new URL(connection.baseURL).origin
    const changed = () => { if (!signal.aborted) ctx.emit('llm/models-updated', id) }
    const platform = row.provider === platformId ? new PlatformLogin(ctx.credentials, id, signal, changed) : undefined
    const credential = async (url: string) => {
      signal.throwIfAborted()
      if (new URL(url).origin !== origin) throw new Error('DeepSeek account destination changed.')
      if (platform) {
        const auth = await platform.credential(url)
        if (!auth) return
        return { ...auth, revoked: AbortSignal.any([auth.revoked, signal]),
          async onRequestError(error: unknown) {
            if (error instanceof LlmError && error.failure.status === 401) await auth.reject?.()
            return error
          } }
      }
      const auth = await requireCredential()
      if (auth.type !== 'api_key' || !auth.key) throw new Error('Expected DeepSeek API key.')
      return { headers: { 'x-api-key': auth.key }, revoked: signal }
    }
    const follow = origin === new URL(PUBLIC_BASE_URL).origin && isBuiltInCatalog(connection.models)
    const settings = follow ? { url: modelListingURL(connection.baseURL), ...resolveListingTiming(config, id) } : undefined
    const cache = new ModelListingCache({ settings: () => settings, credential, changed, now: Date.now,
      load: requestModelListing, info() {}, warn() { ctx.logger.warn('Cannot refresh DeepSeek model catalog.') } })
    signal.addEventListener('abort', () => { void cache.dispose() }, { once: true })
    const overrides = Object.fromEntries(Object.entries(config.modelOverrides ?? {}).map(([key, override]) =>
      [key, Object.fromEntries(Object.entries(override).filter(([, value]) => value !== undefined &&
        (!Array.isArray(value) || value.length)))]))
    function resolve(view?: ListingView) {
      const catalog = view && resolveListedCatalog({ listing: view.listing?.entries, supported: connection.models,
        overrides, routeMaxTokens: connection.maxTokens, clientVersion: APP_IDENTITY.version })
      return { ...connection, models: catalog?.resolution ?? connection.models, catalog }
    }
    const adapter = new DeepSeekAdapter({
      providerName: displayName,
      options: () => resolve(settings ? cache.current() : undefined),
      connect: async request => resolve(settings && await cache.view(settings, request)),
      admit: (active, model) => refuseListedModel(model, active.catalog?.refusals.get(model)),
      discoverModels: async provider => {
        const view = settings && await cache.view(settings)
        if (view && !view.authenticated) return []
        const { catalog } = resolve(view)
        return (catalog?.offered ?? connection.models).map(model => catalogModelInfo(provider, model, catalog?.badges.get(model.id)))
      },
      resolveAuth: (_, url) => credential(url),
      missingCredential: () => new LlmError('Sign in to the selected DeepSeek account.', 'MISSING_CREDENTIAL'),
      resolveUserId: () => getOrCreateAnonymousUserId(),
      ...attachmentOptions(ctx),
      prepareExtensions: async () => ({ fields: {}, accept: async () => {} }),
    })
    return { adapter, provider: undefined, platform }
  }

  // Compile under the original id to retain the exact protocol, model overrides
  // and limits. Only the registration and credential address belong to the alias.
  // 按原供应商编译协议、模型覆盖和限制，仅路由与凭据使用账号独立标识。
  const resolved = accountProfile(source)
  const base = resolved.piProvider!
  const extra = source.supplement && !source.gateway ? compileGateway(source.supplement) : undefined
  const extensions = new Set(extra?.piProvider.getModels().map(m => m.id))
  const route = (model: string) => extra && extensions.has(model) ? extra.piProvider : base
  const models = [...base.getModels(), ...extra?.piProvider.getModels() ?? []].map(m => ({ ...m, provider: id }))
  const provider: Provider = {
    id, name: displayName, baseUrl: base.baseUrl, getModels: () => models,
    auth: source.deviceLogin && isMiniMax(row.provider) ? { ...base.auth, oauth: miniMaxLogin(row.provider) } : base.auth,
    stream: (model, context, options) => route(model.id).stream({ ...model, provider: row.provider }, context, options),
    streamSimple: (model, context, options) => {
      signal.throwIfAborted()
      return route(model.id).streamSimple({ ...model, provider: row.provider }, context, { ...options,
        signal: options?.signal ? AbortSignal.any([options.signal, signal]) : signal })
    },
  }
  const routes = new Map([[id, { ...resolved, provider: id, displayName, piProvider: provider,
    configuredMaxTokens: new Map([...resolved.configuredMaxTokens, ...extra?.configuredMaxTokens ?? []]) }]])
  const adapter = new PiAiAdapter({
    profiles: () => routes,
    resolveApiKey: async () => { await requireCredential(); return undefined },
    auth: { credentials: { ...store, read: async () => requireCredential() }, authContext: localAuth },
    prepareHeaders: (request, headers) => ctx.waterfall('llm-pi-ai/request-headers', request, headers, () => headers),
    ...attachmentOptions(ctx),
  })
  return { adapter, provider }
}
