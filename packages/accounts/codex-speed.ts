import { dispatched, meterAdapter, observeTier } from '../usage/service-tier.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Provider } from '@earendil-works/pi-ai'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { boundedJSON, object } from '../extensions/http.ts'
import { readTiers, speeds, speedPayload } from '../provider-chatgpt/speed.ts'
import type { SpeedTier } from '../provider-chatgpt/contracts.ts'
import { codexId } from './contracts.ts'
import type { Profile } from './store.ts'
import { codexSession } from './usage.ts'

const baseURL = 'https://chatgpt.com/backend-api'
const catalogURL = baseURL + '/codex/models?client_version=0.177.1'
const lifetime = 5 * 60_000
type Cached = { until: number; models: Map<string, SpeedTier[]> }
const cache = new WeakMap<object, Map<string, Cached>>()

export async function codexSpeeds(ctx: Context, row: Profile | undefined, model: string, signal: AbortSignal, token?: string) {
  const { auth, deadline, verify } = await codexSession(ctx.credentials, row, signal)
  if (token !== undefined && auth.access !== token) throw new Error('Codex login changed.')
  const identity = speeds(auth.accountId)
  let entries = cache.get(ctx.credentials)
  if (!entries) cache.set(ctx.credentials, entries = new Map())
  const key = (row?.id ?? codexId) + '/' + identity.owner
  let found = entries.get(key)
  if (!found || found.until <= Date.now()) {
    const response = await fetch(catalogURL, {
      headers: { Authorization: 'Bearer ' + auth.access, 'ChatGPT-Account-Id': auth.accountId, Accept: 'application/json' },
      signal: deadline, cache: 'no-store', redirect: 'error',
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('Codex catalog unavailable.')
    }
    const data = await boundedJSON(response, 8 * 1024 * 1024)
    if (!object(data) || !Array.isArray(data.models)) throw new Error('Invalid Codex catalog.')
    const models = new Map<string, SpeedTier[]>()
    for (const entry of data.models) {
      if (!object(entry) || entry.visibility !== 'list' || typeof entry.slug !== 'string') continue
      if (models.has(entry.slug)) throw new Error('Duplicate Codex model.')
      models.set(entry.slug, readTiers(entry))
    }
    await verify()
    for (const [id, item] of entries) if (item.until <= Date.now()) entries.delete(id)
    entries.set(key, found = { models, until: Date.now() + lifetime })
  }
  return { ...identity, tiers: found.models.get(model) ?? [] }
}

export function codexProvider(ctx: Context, provider: Provider, row?: Profile): Provider {
  return { ...provider, streamSimple(model, context, options) {
    const preference = ctx.openvulcanControl?.responseSpeeds?.get()[(row?.id ?? codexId) + '/' + model.id]
    if (model.api !== 'openai-codex-responses' || model.baseUrl !== baseURL)
      return provider.streamSimple(model, context, options)
    return provider.streamSimple(model, context, { ...options,
      onProviderStreamEvent(event, target) {
        observeTier(event)
        return options?.onProviderStreamEvent?.(event, target)
      },
      async onPayload(body, target) {
        if (!preference) return dispatched(await options?.onPayload?.(body,target) ?? body)
        if (!options?.apiKey) throw new Error('Missing Codex grant.')
        const current = await codexSpeeds(ctx, row, model.id, options.signal ?? new AbortController().signal, options.apiKey)
        const payload = await options.onPayload?.(body, target) ?? body
        if (!object(payload)) throw new Error('Invalid Codex payload.')
        return dispatched(speedPayload(payload, preference, current))
      } })
  } }
}

type Config = ConstructorParameters<typeof PiAiAdapter>[0]

// DSH RC.1 exposes no payload hook on its original route. Decorate just this
// instance's Codex profile, retaining the host's credential, replay and stream pipeline.
// 原生线路没有请求体钩子，仅包装当前实例的 Codex 配置，保留宿主的凭据、回放和流式处理。
export function installCodexSpeed(ctx: Context) {
  let bound: Config | undefined
  let detach: (() => void) | undefined
  function attach() {
    const runtime = ctx.llm as unknown as { adapters?: Map<string, { adapter: unknown }> }
    const adapter = runtime.adapters instanceof Map ? runtime.adapters.get(codexId)?.adapter : undefined
    const config = adapter instanceof PiAiAdapter ? (adapter as unknown as { config: Config }).config : undefined
    if (config === bound) return
    detach?.()
    bound = undefined
    if (!(adapter instanceof PiAiAdapter) || !config || typeof config.profiles !== 'function' ||
      !Object.getOwnPropertyDescriptor(config, 'profiles')?.writable) return
    const original = config.profiles
    let previous: ReturnType<Config['profiles']> | undefined
    let wrapped: ReturnType<Config['profiles']> | undefined
    const profiles = () => {
      const source = original.call(config)
      if (previous === source && wrapped) return wrapped
      const route = source.get(codexId)
      if (!route?.piProvider || route.piProvider.baseUrl !== baseURL) return source
      previous = source
      wrapped = new Map(source).set(codexId, { ...route, piProvider: codexProvider(ctx, route.piProvider) })
      return wrapped
    }
    config.profiles = profiles
    const unmeter = meterAdapter(adapter,codexId)
    bound = config
    detach = () => { unmeter(); if (config.profiles === profiles) config.profiles = original }
  }
  ctx.on('llm/adapters-updated', attach)
  ctx.effect(() => () => detach?.(), 'OpenVulcan Codex speed')
  attach()
  return () => !!bound
}
