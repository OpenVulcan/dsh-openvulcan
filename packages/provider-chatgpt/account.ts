import { respond } from './callback.ts'
import { randomUUID } from 'node:crypto'
import { createServer, type Server, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { credentialKey, type CredentialProvider, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { challenge, discover, exchange, object, readGrant, renew, required, revoke, type Grant, type Identity } from './protocol.ts'
import type { Catalog } from '../model-catalog/runtime.ts'
import { readWindow } from './windows.ts'
import { speedTiers, type Action, type PlanModel, type PlanStatus } from './contracts.ts'

const installation = credentialKey('openvulcan', 'installation')
export const loginLifetime = 5 * 60_000
const refreshMargin = 3 * 60_000
const callbackPath = '/auth/callback'

type Store = Pick<CredentialProvider, 'readRecord' | 'modifyRecord' | 'deleteRecord'>
interface Login {
  owner?: string
  link?: string
  server: Server
  controller: AbortController
  timer: NodeJS.Timeout
  committing: boolean
}

interface Registration extends Identity { id: string }

type Listing = Awaited<ReturnType<typeof discover>>

// Only normalized public fields belong in the registration's snapshot. An empty
// successful listing is different from an unsuccessful initial discovery.
// 清单只保存经过校验的模型字段。成功返回空列表与首次获取失败需分开处理。
function restoreListing(raw: unknown, grant: Grant): Listing | undefined {
  if (!object(raw) || raw.version !== 1 || raw.client !== grant.client || raw.subject !== grant.subject ||
      !Array.isArray(raw.models) || typeof raw.invalidWindows !== 'number' ||
      !Number.isSafeInteger(raw.invalidWindows) || raw.invalidWindows < 0) return
  const models: PlanModel[] = []
  const ids = new Set<string>()
  for (const row of raw.models) {
    if (!object(row) || typeof row.id !== 'string' || !row.id || ids.has(row.id) || typeof row.name !== 'string' ||
        !row.name || !Array.isArray(row.tiers) || !row.tiers.every(t => speedTiers.includes(t))) return
    ids.add(row.id)
    let window: PlanModel['window']
    if (row.window !== undefined) {
      if (!object(row.window)) return
      try { window = readWindow({ context_window: row.window.recommended, max_context_window: row.window.maximum }) }
      catch { return }
      if (!window) return
    }
    models.push({ id: row.id, name: row.name, description: row.id, window, tiers: row.tiers })
  }
  return { models, invalidWindows: raw.invalidWindows }
}

function saved(record?: CredentialRecord): { registrations: Registration[]; grant?: Grant; listing?: unknown } {
  if (!record) return { registrations: [] }
  const invalid = new Error('Invalid ChatGPT credential record.')
  if (record.kind !== 'grant' || !object(record.payload) || !Array.isArray(record.payload.registrations)) throw invalid
  const ids = new Set<string>()
  const clients = new Set<string>()
  const registrations = record.payload.registrations.map((row: unknown) => {
    if (!object(row)) throw invalid
    const id = required(row.id)
    const client = required(row.client)
    if (ids.has(id) || clients.has(client)) throw invalid
    ids.add(id)
    clients.add(client)
    return { id, client, subject: required(row.subject), email: typeof row.email === 'string' ? row.email : undefined }
  })
  const grant = record.payload.grant === undefined ? undefined : readGrant(record.payload.grant)
  if (grant && !registrations.some(r => r.client === grant.client && r.subject === grant.subject)) throw invalid
  return { registrations, grant, listing: record.payload.listing }
}

export class PlanAccount {
  private login?: Login
  private lifetime = new AbortController()
  private grant?: Grant
  private registrations: Registration[] = []
  private working = false
  private problem?: string
  private hidden = 0
  private readonly ready: Promise<void>
  private version = 0
  private discovered: PlanModel[] = []

  get models(): PlanModel[] {
    if (!this.catalog) return this.discovered.filter(model => this.supported.has(model.id))
    const entry = this.catalog.provider('openai')?.entries.find(e => e.id === 'chatgpt-plan')
    const specs = new Map(entry?.models.map(model => [model.id, model]))
    return this.discovered.flatMap(model => {
      const spec = specs.get(model.id)
      if (!spec || (spec.maxOutputTokens === undefined && !this.supported.has(model.id))) return []
      return [{ ...model, spec, window: model.window ?? {
        recommended: spec.contextWindow, maximum: spec.maxContextWindow,
      } }]
    })
  }

  constructor(private readonly storage: Store, private readonly supported: ReadonlySet<string>,
    private readonly notify: () => void, private readonly catalog?: Pick<Catalog, 'provider'>,
    private readonly account = credentialKey('openvulcan', 'chatgpt'),
    private onFirstGrant?: () => Promise<void>) {
    this.ready = this.load()
  }

  private replace(grant?: Grant) {
    this.lifetime.abort()
    this.lifetime = new AbortController()
    this.version++
    this.grant = grant
    this.discovered = []
    this.hidden = 0
    this.notify()
  }

  private async load() {
    const signal = this.lifetime.signal
    try {
      const { registrations, grant, listing } = saved(await this.storage.readRecord(this.account))
      if (signal.aborted) return
      this.registrations = registrations
      if (!grant) return
      this.grant = grant
      // Only pre-snapshot registrations need a one-time discovery on upgrade.
      // 只有旧版无清单记录的账号在升级时自动获取一次。
      if (listing === undefined) return await this.refreshCatalog(true)
      const cached = restoreListing(listing, grant)
      if (cached) {
        this.discovered = cached.models
        this.hidden = cached.invalidWindows
      } else this.problem = 'catalog'
      this.notify()
    } catch {
      this.problem = 'storage'
    }
  }

  async initialized() { await this.ready }

  // Refresh under the host's cross-process credential lock, rechecking expiry after waiting.
  // 在宿主的跨进程凭据锁内再次检查有效期，避免重复使用已轮换的刷新令牌。
  async token() {
    const prior = this.grant
    const signal = this.lifetime.signal
    if (!prior || signal.aborted) throw new Error('Sign in with ChatGPT first.')
    const fresh = (grant: Grant) => grant.expires > Date.now() + refreshMargin
    const matches = (grant?: Grant) => grant && grant.client === prior.client && grant.subject === prior.subject
    let stored = saved(await this.storage.readRecord(this.account)).grant
    if (!stored || !matches(stored)) throw new Error('ChatGPT registration changed.')
    if (!fresh(stored)) {
      stored = saved(await this.storage.modifyRecord(this.account, async record => {
        const { grant: current, registrations, listing } = saved(record)
        if (!current || !matches(current)) throw new Error('ChatGPT registration changed.')
        if (fresh(current)) return
        const rotated = await renew(current, signal)
        signal.throwIfAborted()
        return { kind: 'grant', payload: { registrations, grant: rotated, ...(listing !== undefined && { listing }) } }
      })).grant
    }
    signal.throwIfAborted()
    if (!stored || !matches(stored) || stored.expires <= Date.now()) throw new Error('ChatGPT authorization expired.')
    this.grant = stored
    return stored
  }

  private async refreshCatalog(first = false) {
    const signal = this.lifetime.signal
    const owner = this.grant
    if (!owner) return
    const persist = (result?: Listing) => this.storage.modifyRecord(this.account, async record => {
      signal.throwIfAborted()
      const { registrations, grant, listing } = saved(record)
      if (!grant || grant.client !== owner.client || grant.subject !== owner.subject) throw new Error('ChatGPT registration changed.')
      if (!result && listing !== undefined) return
      const snapshot = { version: 1, client: grant.client, subject: grant.subject, ...result }
      return { kind: 'grant', payload: { registrations, grant, listing: JSON.parse(JSON.stringify(snapshot)) } }
    })
    try {
      const result = await discover(await this.token(), signal)
      await persist(result)
      signal.throwIfAborted()
      this.discovered = result.models
      this.hidden = result.invalidWindows
      this.problem = undefined
    } catch {
      if (signal.aborted) return
      // Record a failed first attempt so restarting never becomes a retry loop.
      // 首次失败只记录已尝试，保留已有清单，后续由用户手动重试。
      this.problem = 'catalog'
      if (first) {
        try { await persist() } catch { this.problem = 'storage' }
      }
    }
    if (!signal.aborted) this.notify()
  }

  private async hostId() {
    const record = await this.storage.modifyRecord(installation, async existing =>
      existing ? undefined : { kind: 'grant', payload: randomUUID() })
    if (record?.kind !== 'grant' || typeof record.payload !== 'string' ||
        !/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(record.payload)) {
      throw new Error('Invalid OpenVulcan installation ID.')
    }
    return record.payload
  }

  private cancel(reason?: string) {
    const attempt = this.login
    if (!attempt || attempt.committing) return
    this.login = undefined
    clearTimeout(attempt.timer)
    attempt.controller.abort()
    attempt.server.close()
    attempt.server.closeAllConnections()
    this.problem = reason
  }

  private async start(registration?: string, owner?: string, language?: string) {
    const prior = registration === undefined ? this.grant : this.registrations.find(r => r.id === registration)
    if (registration !== undefined && (this.grant || !prior)) throw new Error('Unknown ChatGPT registration.')
    const signal = this.lifetime.signal
    const hostId = await this.hostId()
    signal.throwIfAborted()
    const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 })
    const controller = new AbortController()
    const attempt: Login = { server, controller, committing: false,
      timer: setTimeout(() => this.cancel('timeout'), loginLifetime) }
    this.login = attempt
    this.problem = undefined
    try {
      server.listen({ host: '127.0.0.1', port: 0, signal: controller.signal })
      await once(server, 'listening', { signal: controller.signal })
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('Loopback listener unavailable.')
      const origin = 'http://127.0.0.1:' + address.port
      const proof = challenge(hostId, origin + callbackPath, prior)
      let claimed = false
      server.on('request', (req, res) => {
        const locale = language ?? req.headers['accept-language']
        const url = URL.parse(req.url ?? '', origin)
        if (claimed || req.method !== 'GET' || req.headers.host !== url?.host ||
          url?.origin !== origin || url.pathname !== callbackPath || url.searchParams.get('state') !== proof.state) {
          return respond(res, 400, locale)
        }
        claimed = true
        void this.complete(attempt, () => exchange(proof, url.searchParams, controller.signal, prior), res, locale)
      })
      attempt.owner = owner
      attempt.link = proof.url
      return proof.url
    } catch {
      this.cancel('login')
      throw new Error('Could not start ChatGPT authorization.')
    }
  }

  private async complete(attempt: Login, exchangeCode: () => Promise<Grant>, res: ServerResponse, locale?: string) {
    try {
      const grant = await exchangeCode()
      if (attempt !== this.login) return
      attempt.committing = true
      const updated = await this.storage.modifyRecord(this.account, async record => {
        const { grant: current, registrations } = saved(record)
        const existing = registrations.find(r => r.client === grant.client)
        if (current?.client !== this.grant?.client || current?.subject !== this.grant?.subject ||
            (existing && existing.subject !== grant.subject)) throw new Error('ChatGPT registration changed.')
        const registration = { id: existing?.id ?? randomUUID(), client: grant.client,
          subject: grant.subject, email: grant.email }
        return { kind: 'grant', payload: { grant,
          registrations: [registration, ...registrations.filter(r => r.client !== grant.client)] } }
      })
      if (this.onFirstGrant) {
        try {
          await this.onFirstGrant()
          this.onFirstGrant = undefined
        } catch (error) {
          await this.storage.deleteRecord(this.account)
          throw error
        }
      }
      this.registrations = saved(updated).registrations
      if (this.lifetime.signal.aborted) return
      this.replace(grant)
      respond(res, 200, locale)
      await this.refreshCatalog(true)
    } catch {
      if (this.login !== attempt) return
      this.problem = 'login'
      if (!res.headersSent) respond(res, 400, locale)
    } finally {
      clearTimeout(attempt.timer)
      attempt.server.close()
      if (this.login === attempt) this.login = undefined
    }
  }

  private async disconnect() {
    const active = this.grant
    if (!active) {
      if (this.problem !== 'storage') return
      await this.storage.deleteRecord(this.account)
      this.registrations = []
      this.problem = undefined
      return
    }
    // Take the latest rotated token under the credential lock. Retain only registration identities on disk.
    // 在凭据锁内取到最后一次轮换的令牌，磁盘只保留注册映射。
    let latest: Grant | undefined
    const updated = await this.storage.modifyRecord(this.account, async record => {
      const { grant, registrations } = saved(record)
      if (!grant || grant.client !== active.client || grant.subject !== active.subject) {
        throw new Error('ChatGPT registration changed.')
      }
      latest = grant
      return { kind: 'grant', payload: { registrations } }
    })
    this.registrations = saved(updated).registrations
    this.replace()
    this.problem = undefined
    if (latest) {
      try { await revoke(latest) } catch { this.problem = 'revoke' }
    }
  }

  async command(action: Action, registration?: string, owner?: string, language?: string): Promise<PlanStatus> {
    await this.ready
    let authorizationUrl: string | undefined
    if (action !== 'status') {
      if (this.working || (this.login && action !== 'cancel')) throw new Error('Account operation in progress.')
      this.working = true
      try {
        if (action === 'start') authorizationUrl = await this.start(registration, owner, language)
        if (action === 'cancel') this.cancel()
        if (action === 'disconnect') await this.disconnect()
        if (action === 'refresh' && this.grant) await this.refreshCatalog()
      } finally { this.working = false }
    }
    // A remounted page may recover its own pending link, never another client's.
    // 页面重挂后仅向发起登录的客户端恢复待授权链接。
    if (action === 'status' && owner && this.login?.owner === owner) authorizationUrl = this.login.link
    return { signedIn: !!this.grant, email: this.grant?.email, pending: !!this.login,
      registrations: this.grant ? [] : this.registrations.map(({ id, email }) => ({ id, email })),
      models: this.models, unavailable: this.hidden + this.discovered.length - this.models.length, problem: this.problem, authorizationUrl }
  }

  get subject() { return this.grant?.subject }
  get committing() { return !!this.login?.committing }
  get generation() { return this.version }
  get signal() { return this.lifetime.signal }

  dispose() {
    this.cancel()
    this.lifetime.abort()
    this.grant = undefined
    this.discovered = []
  }
}
