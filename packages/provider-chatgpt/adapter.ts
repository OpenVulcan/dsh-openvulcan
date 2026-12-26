import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import type { ImageAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { LlmAdapter, LlmError, resolveImageAttachmentAccess, resolveRetryPolicy,
  type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter, Config, type ResolvedPiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import { enabled, modelKey, type Visibility } from '../core/catalog.ts'
import { planId, planName, type PlanModel } from './contracts.ts'
import { effectiveWindow, type WindowPreferences } from './windows.ts'
import { management, prepareHistory, type PreparedHistory } from './checkpoint.ts'
import { api, object } from './protocol.ts'
import type { PlanAccount } from './account.ts'

const native = openaiProvider()
const catalog = new Map(native.getModels()
  .filter(model => model.api === 'openai-responses' && model.baseUrl === api)
  .map(model => [model.id, model]))
export const supported = new Set(catalog.keys())

function capabilities({ id, spec }: PlanModel) {
  const entry = catalog.get(id)!
  if (!spec) return entry
  const thinkingLevelMap = { ...entry.thinkingLevelMap }
  for (const level of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const) {
    if (!spec.reasoningEfforts.includes(level)) thinkingLevelMap[level] = null
  }
  return { ...entry, input: entry.input.filter(item => spec.input.includes(item)), thinkingLevelMap,
    reasoning: entry.reasoning && spec.reasoningEfforts.length > 0 }
}

const stateHeader = 'x-codex-turn-state'
interface Turn { id: string; value?: string }

export class TurnState {
  private readonly sessions = new Map<string, Turn>()

  begin(request: GenerateOptions, registration: number, user?: string) {
    const session = request.sessionId
    if (!session || request.purpose) return
    if (!user) return
    const id = JSON.stringify([registration, request.model, user])
    const last = this.sessions.get(session)
    const turn: Turn = last?.id === id ? last : { id }
    this.sessions.delete(session)
    this.sessions.set(session, turn)
    if (this.sessions.size > 128) this.sessions.delete(this.sessions.keys().next().value!)
    return turn
  }

  clear() { this.sessions.clear() }
}

// The public route must stay distinct from OpenAI API keys throughout tool replay.
// 回放工具历史时保持独立线路标识，避免与 OpenAI API Key 线路混用。
export function planPayload(payload: unknown) {
  if (!object(payload) || !Array.isArray(payload.input)) throw new Error('Invalid Responses payload.')
  const clean = { ...payload }
  for (const key of ['max_output_tokens', 'temperature', 'prompt_cache_options', 'prompt_cache_retention']) {
    delete clean[key]
  }
  return { ...clean, input: payload.input, stream: true, store: false }
}

const defaults = Config({ providers: { [planId]: {} } }).providers.get()[planId]!
type PiProvider = NonNullable<ResolvedPiAiProviderProfile['piProvider']>

function profile(piProvider: PiProvider): ResolvedPiAiProviderProfile {
  return {
    provider: planId, displayName: planName, piProvider, transport: 'sse', cacheRetention: 'short',
    streamIdleTimeoutMs: defaults.streamIdleTimeoutMs,
    maxRequestImageBytes: defaults.maxRequestImageBytes,
    maxRequestImages: defaults.maxRequestImages,
    requestImageBudgetCount: defaults.requestImageBudgetCount,
    requestImagePixelBudget: defaults.requestImagePixelBudget,
    imageOffloadCountQuantum: Math.min(10, defaults.maxRequestImages),
    retryPolicy: resolveRetryPolicy(undefined, 'OpenVulcan ChatGPT'),
    configuredMaxTokens: new Map(), modelErrors: new Map(),
  }
}

export class PlanAdapter extends LlmAdapter {
  readonly turns = new TurnState()

  constructor(private readonly ctx: Context, private readonly account: PlanAccount,
    private readonly flags: () => Visibility,
    private readonly windows: () => WindowPreferences = () => ({}),
    private readonly threshold: () => number = () => 0) { super() }

  override providerInfo() { return { id: planId, name: planName } }

  private available() {
    const flags = this.flags()
    const provider = { id: planId, name: planName, models: this.account.models }
    return provider.models.filter(model => enabled(provider, model, flags))
  }

  override async listModels(provider: string) {
    await this.account.initialized()
    if (provider !== planId) return []
    return this.available().map(model => ({
      id: model.id, name: model.name, description: model.description, provider, inputModalities: capabilities(model).input,
    }))
  }

  private adapter(modelId: string, request?: GenerateOptions, preparedWindow?: number, history?: PreparedHistory) {
    const generation = this.account.generation
    const accountSignal = this.account.signal
    const turn = request && this.turns.begin(request, generation, history?.user)
    const windows = this.windows()
    const models = this.available().map(model => {
      const { id, name, window } = model
      const entry = capabilities(model)
      const choice = windows[modelKey({ id: planId }, { id })]
      const current = window ? effectiveWindow(window, choice) : entry.contextWindow
      // A change affects the next preparation, not a request already budgeted by Harness.
      // 当前请求沿用 Harness 准备阶段的预算，改动从下次准备开始生效。
      const contextWindow = id === modelId ? preparedWindow ?? current : current
      return { ...entry, name, provider: planId, contextWindow,
        compat: { ...entry.compat, supportsMidConvoEffort: false, supportsMaxOutputTokens: false } }
    })
    const limit = this.threshold()
    const active = () => !accountSignal.aborted && this.account.generation === generation &&
      this.available().some(model => model.id === modelId)
    const provider: PiProvider = {
      id: planId, name: planName, baseUrl: api, getModels: () => models,
      auth: { apiKey: {
        name: planName,
        async resolve({ credential }) {
          if (!credential?.key) throw new Error('Missing ChatGPT grant.')
          return { auth: { apiKey: credential.key }, source: 'OAuth' }
        },
      } },
      stream() { throw new Error('Use the Harness stream adapter.') },
      streamSimple(model, context, opts) {
        if (!active() || model.id !== modelId || model.api !== 'openai-responses' || model.baseUrl !== api || !opts?.apiKey) {
          throw new Error('ChatGPT authorization or model changed.')
        }
        const signal = opts.signal ? AbortSignal.any([opts.signal, accountSignal]) : accountSignal
        return native.streamSimple(model as ReturnType<typeof native.getModels>[number], context, {
          ...opts, signal,
          onPayload(payload) {
            const body = planPayload(payload)
            if (history) body.input = history.restore(body.input)
            return { ...body, context_management: management(model.contextWindow, request?.purpose, limit, history?.priorInput) }
          },
          onProviderStreamEvent(event, used) {
            history?.capture?.observe(event)
            history?.inline?.observe(event)
            return opts.onProviderStreamEvent?.(event, used)
          },
          headers: { ...opts.headers, ...(turn?.value ? { [stateHeader]: turn.value } : {}) },
          onResponse(response, used) {
            const state = response.headers[stateHeader]
            if (response.status === 401) throw new Error('Sign in with ChatGPT again.')
            if (turn && !turn.value && response.status >= 200 && response.status < 300 && state) turn.value = state
            return opts.onResponse?.(response, used)
          },
          fetch: async (input, init) => {
            const url = input instanceof Request ? input.url : String(input)
            const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))
            if (url !== api + '/responses' || !active() || headers.get('authorization') !== 'Bearer ' + opts.apiKey) {
              throw new Error('Invalid ChatGPT dispatch.')
            }
            // The SDK may inherit API-key project routing from the shell.
            // 套餐请求不能继承终端里为 API Key 设置的项目或组织。
            headers.delete('OpenAI-Project')
            headers.delete('OpenAI-Organization')
            return fetch(input, { ...init, headers, redirect: 'error' })
          },
        })
      },
    }
    const profiles = new Map([[planId, profile(provider)]])
    return new PiAiAdapter({
      profiles: () => profiles,
      resolveApiKey: async () => {
        if (!active()) throw new LlmError('ChatGPT model unavailable.', 'UNKNOWN_MODEL')
        try { return (await this.account.token()).access }
        catch { throw new LlmError('Please sign in with ChatGPT again.', 'MISSING_CREDENTIAL') }
      },
      auth: {
        authContext: { env: async () => undefined, fileExists: async () => false },
        credentials: {
          read: async () => undefined, list: async () => [],
          modify: async () => { throw new Error('Managed by OpenVulcan.') },
          delete: async () => { throw new Error('Managed by OpenVulcan.') },
        },
      },
      resolveAttachments: () => this.ctx.get('attachments'),
      resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments,
        path => this.ctx.get('fs')?.processPathFromHostPath(path), ref),
    })
  }

  override imageRequestPricing(provider: string, model: string) {
    return this.adapter(model).imageRequestPricing(provider, model)
  }

  override imageRequestTarget(provider: string, model: string, image: ImageAttachmentRef) {
    return this.adapter(model).imageRequestTarget(provider, model, image)
  }

  override async resolveModel(provider: string, model: string, signal?: AbortSignal) {
    await this.account.initialized()
    signal?.throwIfAborted()
    return this.adapter(model).resolveModel(provider, model, signal)
  }

  override async prepareCall(provider: string, model: string, signal?: AbortSignal) {
    await this.account.initialized()
    const generation = this.account.generation
    const info = await this.resolveModel(provider, model, signal)
    return { model: info, stream: (options: GenerateOptions) => {
      if (this.account.generation !== generation || options.provider !== provider || options.model !== model) {
        throw new LlmError('ChatGPT registration changed. Select the model again.', 'MISSING_CREDENTIAL')
      }
      return this.dispatch(options, generation, info.context?.contextWindow)
    } }
  }

  private async *dispatch(options: GenerateOptions, generation: number, preparedWindow?: number) {
    if (generation !== this.account.generation || options.provider !== planId) {
      throw new LlmError('ChatGPT registration changed. Select the model again.', 'MISSING_CREDENTIAL')
    }
    const subject = this.account.subject
    if (!subject) throw new LlmError('Sign in with ChatGPT first.', 'MISSING_CREDENTIAL')
    const signal = this.account.signal
    const history = await prepareHistory(this.ctx, options, subject)
    signal.throwIfAborted()
    options.signal?.throwIfAborted()
    const stream = this.adapter(options.model, options, preparedWindow, history).stream({ ...options, messages: history.messages })
    if (history.capture) yield* history.capture.record(stream, subject,
      options.signal ? AbortSignal.any([signal, options.signal]) : signal)
    else if (history.inline) yield* history.inline.record(stream, subject, options)
    else yield* stream
  }

  override async *stream(options: GenerateOptions) {
    await this.account.initialized()
    yield* this.dispatch(options, this.account.generation)
  }
}
