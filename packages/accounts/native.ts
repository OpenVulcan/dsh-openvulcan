import { meterAdapter } from '../usage/service-tier.ts'
import { deepSeekDirectory } from './deepseek-directory.ts'
import { designKey, designGrants, designGranted, type DesignGrants } from './open-design.ts'
import { designModalities, attachmentOptionsForRequest } from './attachment-input.ts'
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
  refuseListedModel, resolveAdapterOptions, resolveListedCatalog,
  resolveListingTiming, type ModelOverride, type ModelListingOptions, type Options, type ListingView } from '@deepseek-ai/dsh-llm-deepseek'
import { object } from '../provider-chatgpt/protocol.ts'
import { planId, planName } from '../provider-chatgpt/contracts.ts'
import { codexId, isStepPlan, qwenUsage, supplementCatalogs, type AccountSource } from './contracts.ts'
import { codexProvider } from './codex-speed.ts'
import { tokenPlanRegion, type Catalog, type UsageSpec } from '../model-catalog/runtime.ts'
import type { Profile } from './store.ts'
import { studioId, studioOrigin, studioPath } from './studio.ts'
import { isMiniMax, miniMaxLogin } from './minimax.ts'
import { localAuth } from './login.ts'
import { compileGateway, gateways, type Gateway } from './services.ts'
import { mergeAdditions, type Addition } from './additions.ts'
import { resolveProfiles } from './resolver.mjs'
import { officialId, platformId, PlatformLogin } from './deepseek.ts'

const builtins = new Map(builtinProviders().map(provider => [provider.id as string, provider]))
// A mixed native route inherits the protocol by model ID. Only a uniform catalog supplies a route default.
// 混合协议入口按模型 ID 继承，只有协议一致的内置目录才会为新模型提供默认协议。
const anthropicModels = new Map<string, AccountSource['anthropicModels']>()
function nativeAnthropicModels(provider: Provider) {
  if (!anthropicModels.has(provider.id)) {
    const models = provider.getModels()
    const ids = models.filter(m => m.api === 'anthropic-messages').map(m => m.id)
    anthropicModels.set(provider.id, !ids.length ? undefined : ids.length === models.length ? 'all' : ids)
  }
  return anthropicModels.get(provider.id)
}

export interface Source extends AccountSource {
  automaticCatalog?: true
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
  const additions = catalog ? ctx.get('openvulcanControl')?.additionalModels.get() : undefined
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
    const standard = official && !config.api && !Object.keys(config.headers ?? {}).length
    const deviceLogin = isMiniMax(id) && standard
    const tokenPlan = standard && tokenPlanRegion(id)
    const owner = standard && (tokenPlan || !config.models?.length) ? supplementCatalogs.get(id) : undefined
    const signed = owner && docs?.find(p => p.id === owner)?.installed?.entries.find(e =>
      e.protocol === 'pi-ai.v1' && e.binding.kind === 'native' && e.binding.providerId === id)
    const service = owner && signed && native
      ? nativeSupplement(owner, signed.models, native, config, additions?.[id] ?? []) : undefined
    const supplement = service?.models.length ? service : undefined
    result.push({ id, name, endpoint, binding, config, usage, reference, supplement, legacyBinding,
      anthropicModels: native && nativeAnthropicModels(native),
      custom: route.declared === true ? true : undefined,
      tokenPlan: tokenPlan ? true : undefined,
      automaticCatalog: owner ? true : undefined,
      modelApis: service?.apis,
      hasProfile: route.declared === false ? value !== undefined : undefined,
      maintained: service || (standard && ((id === officialId && usage) ||
        (id === 'openai' && docs?.some(p => p.installed?.images?.binding.providerId === id)))) ? true : undefined,
      mediaBase: config.baseURL || !route.baseURLEnv?.length ? url : undefined,
      usageNamespace: usage || (tokenPlan && id === qwenUsage.providerId) ? route.settingsNs : undefined,
      environment: id === officialId ? 'DEEPSEEK_API_KEY' : route.nativeAuth?.env[0],
      key: id !== platformId && (!!auth?.apiKey || !native), interactive: id === platformId || !!auth?.apiKey?.login,
      deviceLogin: deviceLogin || undefined, oauth: deviceLogin || !!auth?.oauth && id !== 'openai' && !config.baseURL && !config.api })
  }
  if (catalog) for (const original of gateways(catalog)) {
    const { id, name, baseURL, apis } = original
    if (rows.some(r => r.provider === id)) continue
    const gateway = { ...original, models: mergeAdditions(original.models, apis, additions?.[id] ?? []) }
    const oauth = id === 'open-design-account'
    result.push({ id, name, config: {}, gateway, modelApis: apis, managed: true, endpoint: new URL(baseURL).origin,
      binding: fingerprint(['service', id, baseURL]), usage: queries.get(id), key: !oauth, oauth: oauth || isStepPlan(id),
      deviceLogin: isStepPlan(id) || undefined, maintained: true, interactive: false })
  }
  return result
}

// The mixed Go catalog cannot accept a missing model through DSH's single-protocol override.
// Supply only missing IDs and keep the original credential address, including on removal.
// 混合协议目录无法写入未知模型，只补宿主缺失项，凭据始终从当前原生账号获取。
export function goSupplement(models: Gateway['models'], native: Provider, additions: Addition[] = []): Gateway {
  const known = new Set(native.getModels().map(m => m.id))
  const apis: Gateway['apis'] = ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai']
  return { owner: 'opencode', id: 'opencode-go', name: 'OpenCode Go',
    baseURL: 'https://opencode.ai/inference/go', apis,
    models: mergeAdditions(models, apis, additions).filter(m => !known.has(m.id)) }
}

// Model overrides and an explicit model list are mutually exclusive in pi-ai.
// Mount only the missing signed models in memory, alongside the unchanged host profile.
// 宿主的覆盖项与显式清单互斥。只在内存中补齐缺失模型，不转换或写回原生配置。
function nativeSupplement(owner: string, signed: Gateway['models'], native: Provider,
  config: PiAiProviderProfile, additions: Addition[]): Gateway | undefined {
  if (native.id === 'opencode-go') return goSupplement(signed, native, additions)
  const installed = native.getModels()
  const baseURL = native.baseUrl
  const api = isMiniMax(native.id) ? 'anthropic-messages' : 'openai-completions'
  if (!baseURL || !native.auth?.apiKey || !installed.length ||
    !installed.every(m => m.api === api && m.baseUrl === baseURL)) return
  const existing = new Set((config.models?.length ? config.models : installed).map(m => m.id))
  const models = mergeAdditions(signed, [api], additions).filter(m => m.api === api && !existing.has(m.id))
  return { owner, id: native.id, name: native.name, baseURL, apis: [api], models }
}

export function linkedNativeStore(ctx: Context, original: Source): CredentialStore {
  async function unavailable(): Promise<never> { throw new Error('Manage credentials on the native provider.') }
  return { list: async () => [], modify: unavailable, delete: unavailable,
    async read() {
      const live = sources(ctx).find(s => s.id === original.id)
      if (!live?.hasProfile || !live.automaticCatalog || live.binding !== original.binding ||
          live.reference !== original.reference || live.environment !== original.environment) return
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

export function nativeAccount(ctx: Context, row: Profile, source: Source, store: CredentialStore, signal: AbortSignal,
  recorded?: () => Promise<DesignGrants | undefined>) {
  if (source.gateway?.owner === studioId) {
    const endpoint = studioOrigin(row.workspaceId)
    source = { ...source, endpoint, gateway: { ...source.gateway, baseURL: endpoint + studioPath } }
  }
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
    let cache: ReturnType<typeof deepSeekDirectory> | undefined
    const platform = row.provider === platformId ? new PlatformLogin(ctx.credentials, id, signal, () => {
      cache?.reset()
      changed()
    }) : undefined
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
    if (settings) cache = deepSeekDirectory(ctx, row, settings, credential, signal, changed, source.legacyBinding)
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
      options: () => resolve(cache?.current()),
      connect: async request => {
        const view = await cache?.view()
        request?.throwIfAborted()
        return resolve(view)
      },
      admit: (active, model) => refuseListedModel(model, active.catalog?.refusals.get(model)),
      discoverModels: async provider => {
        const view = await cache?.view()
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
    return { adapter, provider: undefined, platform, directory: cache }
  }

  // Compile under the original id to retain the exact protocol, model overrides
  // and limits. Only the registration and credential address belong to the alias.
  // 按原供应商编译协议、模型覆盖和限制，仅路由与凭据使用账号独立标识。
  const resolved = accountProfile(source)
  const base = row.provider === codexId && source.usage?.protocol === 'codex.v1'
    ? codexProvider(ctx, resolved.piProvider!, row) : resolved.piProvider!
  const extra = source.supplement && !source.gateway ? compileGateway(source.supplement) : undefined
  const extensions = new Set(extra?.piProvider.getModels().map(m => m.id))
  const route = (model: string) => extra && extensions.has(model) ? extra.piProvider : base
  const models = [...base.getModels(), ...extra?.piProvider.getModels() ?? []].map(m => ({ ...m, provider: id }))
  const designModels = source.gateway?.owner === 'open-design'
    ? new Map(source.gateway.models.map(m => [m.id, m])) : undefined
  const provider: Provider = {
    id, name: displayName, baseUrl: base.baseUrl, getModels: () => models,
    auth: source.deviceLogin && isMiniMax(row.provider) ? { ...base.auth, oauth: miniMaxLogin(row.provider) } : base.auth,
    stream: (model, context, options) => route(model.id).stream({ ...model, provider: row.provider }, context, options),
    streamSimple: (model, context, options) => {
      signal.throwIfAborted()
      const scoped = { ...options, signal: options?.signal ? AbortSignal.any([options.signal, signal]) : signal }
      return route(model.id).streamSimple({ ...model, provider: row.provider }, context,
        designModels ? attachmentOptionsForRequest(ctx, id, model, scoped, designModels.get(model.id)) : scoped)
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
  if (row.provider === codexId) meterAdapter(adapter,id)
  if (designModels) {
    const listing = async () => recorded ? recorded() : designGrants(designKey(await requireCredential()))
    const list = adapter.listModels.bind(adapter)
    const resolve = adapter.resolveModel.bind(adapter)
    const prepare = adapter.prepareCall.bind(adapter)
    adapter.listModels = async provider => {
      const offered = await list(provider)
      if (!offered.length) return []
      const grants = await listing()
      signal.throwIfAborted()
      if (!grants) return []
      return offered.filter(model => designGranted(grants, model.id, 'chat')).map(m =>
        designModalities(ctx, id, m.id, m, grants, designModels.get(m.id)))
    }
    const admit = async (model: string, executing = false) => {
      const grants = executing ? await designGrants(designKey(await requireCredential())) : await listing()
      signal.throwIfAborted()
      if (!grants || !designGranted(grants, model, 'chat')) throw new Error('OpenDesign model unavailable for this account.')
      return grants
    }
    adapter.resolveModel = async (provider, model, stop) => {
      const grants = await admit(model)
      return designModalities(ctx, id, model, await resolve(provider, model, stop), grants, designModels.get(model))
    }
    adapter.prepareCall = async (provider, model, stop) => {
      const grants = await admit(model, true)
      const call = await prepare(provider, model, stop)
      return { ...call, model: designModalities(ctx, id, model, call.model, grants, designModels.get(model)) }
    }
  }
  return { adapter, provider }
}
