import { credentialKey, credentialRef, isCredentialRefName, normalizeApiKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { builtinProviders } from '@earendil-works/pi-ai/providers/all'
import type { OAuthCredential } from '@earendil-works/pi-ai'
import { object } from '../provider-chatgpt/protocol.ts'
import type { Source } from './native.ts'
import { parseQuota } from './quota.ts'
import { codexId, type Quota } from './contracts.ts'
import { isolated, type Profile } from './store.ts'

const key = credentialKey('llm-pi-ai', codexId)
const timeout = 15_000
const responseLimit = 512 * 1024
type Store = Pick<CredentialProvider, 'listRecords' | 'readRecord' | 'modifyRecord' | 'deleteRecord'>
export class UsageLoginRequired extends Error {}

function text(value: unknown) {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function positive(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined
}

export function parseUsage(data: unknown, observed = Date.now()): Quota {
  if (!object(data)) throw new Error('Invalid Codex usage.')
  const windows: Quota['windows'] = []
  function bucket(value: unknown, name: string) {
    if (!object(value)) return
    for (const slot of ['primary', 'secondary'] as const) {
      const view = value[slot + '_window']
      if (!object(view) || typeof view.used_percent !== 'number' || !Number.isFinite(view.used_percent)) continue
      const reset = positive(view.reset_at)
      windows.push({ name, slot, remaining: Math.max(0, Math.min(100, 100 - view.used_percent)),
        seconds: positive(view.limit_window_seconds),
        reset: reset && Number.isFinite(new Date(reset * 1000).getTime()) ? reset * 1000 : undefined })
    }
  }
  bucket(data.rate_limit, 'Codex')
  if (Array.isArray(data.additional_rate_limits)) {
    for (const row of data.additional_rate_limits) {
      if (!object(row)) continue
      const name = text(row.limit_name) ?? text(row.metered_feature)
      if (name) bucket(row.rate_limit, name)
    }
  }
  const c = data.credits
  const balance = object(c) && c.has_credits === true && c.unlimited === false ? text(c.balance) : undefined
  const credits = balance && /^-?\d+(?:\.\d+)?$/.test(balance) ? balance : undefined
  if (!windows.length && !credits) throw new Error('Missing Codex usage.')
  return { plan: text(data.plan_type), credits, windows, observed }
}

function grant(value: unknown) {
  if (!object(value) || value.type !== 'oauth' || !text(value.access) || !text(value.refresh) ||
    !text(value.accountId) || !positive(value.expires)) throw new UsageLoginRequired()
  return value as OAuthCredential & { accountId: string }
}

// Only the selected pi-ai Codex grant may authorize this request. Refresh inside
// the same credential lock as inference, never with an API key or ChatGPT grant.
// 只按所选 Codex 路由取凭据，在推理共用的凭据锁内刷新，禁止跨账号借用授权。
export async function codexUsage(store: Store, row: Profile | undefined, signal: AbortSignal, path: string) {
  if (row && row.provider !== codexId) throw new UsageLoginRequired()
  const isolatedStore = row && isolated(store, row)
  async function read() {
    if (row && isolatedStore) return grant(await isolatedStore.read(row.id))
    const record = await store.readRecord(key)
    return grant(record?.kind === 'grant' ? record.payload : undefined)
  }
  const current = await read()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  async function rotate(input: unknown) {
    const auth = grant(input)
    if (auth.accountId !== current.accountId) throw new UsageLoginRequired()
    if (auth.expires > Date.now()) return auth
    const oauth = builtinProviders().find(p => p.id === codexId)?.auth?.oauth
    if (!oauth) throw new UsageLoginRequired()
    const renewed = grant(await oauth.refresh(auth, deadline))
    if (renewed.accountId !== current.accountId) throw new UsageLoginRequired()
    return renewed
  }
  const expired = current.expires <= Date.now()
  if (expired) {
    if (row && isolatedStore) await isolatedStore.modify(row.id, rotate)
    else await store.modifyRecord(key, async record => {
      if (record?.kind !== 'grant') throw new UsageLoginRequired()
      return { kind: 'grant', payload: JSON.parse(JSON.stringify(await rotate(record.payload))) }
    })
  }
  const auth = expired ? await read() : current
  if (auth.accountId !== current.accountId || auth.expires <= Date.now()) throw new UsageLoginRequired()
  const response = await fetch('https://chatgpt.com' + path, {
    headers: { Authorization: 'Bearer ' + auth.access, 'ChatGPT-Account-Id': auth.accountId, Accept: 'application/json' },
    signal: deadline, cache: 'no-store', redirect: 'error',
  })
  if (response.status === 401 || response.status === 403) throw new UsageLoginRequired()
  if (!response.ok) throw new Error('Codex usage unavailable.')
  const quota = parseUsage(JSON.parse(await readBody(response)))
  if ((await read()).accountId !== auth.accountId) throw new UsageLoginRequired()
  return quota
}

async function readBody(response: Response) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Empty account usage response.')
  const chunks: Uint8Array[] = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks, size).toString('utf8')
    size += value.byteLength
    if (size > responseLimit) {
      await reader.cancel()
      throw new Error('Account usage response too large.')
    }
    chunks.push(value)
  }
}

type UsageStore = Store & Pick<CredentialProvider, 'resolve'>

// An alias only reads its own credential. An explicit reference takes precedence
// over a native record, which in turn precedes provider environment discovery.
// 附加账号只读取自身凭据。原账号按显式引用、原生记录、环境发现的次序读取。
async function token(store: UsageStore, source: Source, profile: Profile | undefined, signal: AbortSignal) {
  const id = source.id
  const recordId = credentialKey('llm-pi-ai', id)
  const alias = profile && isolated(store, profile)
  async function resolve(name?: string) {
    if (!name || !isCredentialRefName(name)) return
    return (await store.resolve(credentialRef(name)))?.value
  }
  async function read() {
    if (profile && alias) return alias.read(profile.id)
    if (source.reference !== undefined || id === 'deepseek-official') {
      return { type: 'api_key', key: await resolve(source.reference ?? source.environment) }
    }
    const record = await store.readRecord(recordId)
    if (record === undefined) return { type: 'api_key', key: await resolve(source.environment) }
    if (record.kind === 'api-key') return { type: 'api_key', key: record.key }
    return record.payload
  }
  let auth = await read()
  if (!object(auth)) throw new UsageLoginRequired()
  if (auth.type === 'oauth' && id === 'kimi-coding' && positive(auth.expires) && Number(auth.expires) <= Date.now()) {
    const prior = auth.refresh
    const rotate = async (current: unknown) => {
      const oauth = builtinProviders().find(p => p.id === id)?.auth?.oauth
      if (!oauth || !object(current) || current.type !== 'oauth' || !text(prior)
        || current.refresh !== prior || !positive(current.expires)) throw new UsageLoginRequired()
      const credential = current as OAuthCredential
      return credential.expires > Date.now() ? credential : oauth.refresh(credential, signal)
    }
    if (profile && alias) await alias.modify(profile.id, rotate)
    else await store.modifyRecord(recordId, async current => {
      if (current?.kind !== 'grant') throw new UsageLoginRequired()
      return { kind: 'grant', payload: JSON.parse(JSON.stringify(await rotate(current.payload))) }
    })
    auth = await read()
  }
  if (!object(auth)) throw new UsageLoginRequired()
  const raw = auth.type === 'oauth' && (id === 'kimi-coding' || id === 'openrouter')
    && Number(auth.expires) > Date.now() ? auth.access : auth.type === 'api_key' ? auth.key : undefined
  if (typeof raw !== 'string') throw new UsageLoginRequired()
  const key = normalizeApiKey(raw)
  if (!key.ok) throw new UsageLoginRequired()
  return key.value
}

export async function accountUsage(store: UsageStore, source: Source, profile: Profile | undefined, signal: AbortSignal) {
  const spec = source.usage
  if (!spec || spec.providerId !== source.id || (profile &&
    (profile.provider !== source.id || profile.binding !== source.binding))) throw new UsageLoginRequired()
  if (spec.protocol === 'codex.v1') return codexUsage(store, profile, signal, spec.path)
  // OpenCode Go inference uses different paths per model and has no single pi-ai base URL.
  // Go 的推理路径按模型区分，宿主没有统一的 base URL。
  const origin = spec.protocol === 'go.v1' ? 'https://opencode.ai' : source.endpoint
  if (!origin || !origin.startsWith('https://')) throw new UsageLoginRequired()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  const read = () => token(store, source, profile, deadline)
  const secret = await read()
  if ((spec.protocol === 'mimo-balance.v1' && !/^sk-.+/.test(secret)) ||
    (spec.protocol === 'mimo-plan.v1' && !/^tp-.+/.test(secret))) throw new UsageLoginRequired()
  const response = await fetch(origin + spec.path, {
    headers: { Authorization: 'Bearer ' + secret, Accept: 'application/json' },
    signal: deadline, cache: 'no-store', redirect: 'error',
  })
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 401) throw new UsageLoginRequired()
    throw new Error('Account usage unavailable.')
  }
  const quota = parseQuota(spec.protocol, await readBody(response))
  if (await read() !== secret) throw new UsageLoginRequired()
  return quota
}
