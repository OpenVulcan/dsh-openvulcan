import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import type { PlanModel } from './contracts.ts'
import { readWindow } from './windows.ts'
import { readTiers } from './speed.ts'

export const api = 'https://api.openai.com/v1'
const issuer = 'https://auth.openai.com'
const accounts = issuer + '/api/accounts'
const direct = 'chatgpt.tokens.use.direct'
const invoke = 'resource.invoke'
const initialClient = 'dynamic_agent_client'
const requestTimeout = 25_000

export interface Identity {
  client: string
  subject: string
  email?: string
}

export interface Grant extends Identity {
  access: string
  refresh: string
  expires: number
  scopes: string[]
}

export function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function required(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Invalid ChatGPT authorization data.')
  return value
}

function proof() {
  return randomBytes(32).toString('base64url')
}

export function challenge(host: string, callback: string, current?: Identity) {
  const state = proof()
  const nonce = proof()
  const verifier = proof()
  const query = new URLSearchParams({
    client_id: current?.client ?? initialClient,
    ...(!current ? { agent_name_hint: 'OpenVulcan' } : {}),
    ext_agent_host_id: 'urn:uuid:' + host,
    redirect_uri: callback,
    response_type: 'code',
    resource: api,
    scope: 'openid profile email offline_access ' + invoke + ' ' + direct,
    nonce, state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
  })
  return { url: accounts + '/authorize?' + query, state, nonce, verifier, callback }
}

export type Attempt = ReturnType<typeof challenge>

async function json(url: string, options: RequestInit, signal: AbortSignal): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    ...options, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]),
  })
  if (!response.ok) throw new Error('ChatGPT request failed (HTTP ' + response.status + ').')
  const value: unknown = await response.json()
  if (!object(value)) throw new Error('Invalid ChatGPT response.')
  return value
}

// Pin the issuer and algorithm. The JWT must never decide where keys are fetched.
// 签发者与算法固定，绝不使用令牌中携带的密钥地址。
async function identity(jwt: string, client: string, nonce: string | undefined, signal: AbortSignal) {
  const [head, body, signature, extra] = jwt.split('.')
  const invalid = new Error('ChatGPT identity verification failed.')
  if (!head || !body || !signature || extra !== undefined ||
    ![head, body, signature].every(part => /^[a-zA-Z0-9_-]+$/.test(part))) throw invalid
  const header: unknown = JSON.parse(Buffer.from(head, 'base64url').toString())
  if (!object(header) || header.alg !== 'RS256' || typeof header.kid !== 'string' || header.crit) throw invalid
  const { keys } = await json(issuer + '/.well-known/jwks.json', {}, signal)
  if (!Array.isArray(keys)) throw invalid
  const key = keys.find((k: unknown) => object(k) && k.kty === 'RSA' && k.kid === header.kid
    && (!k.use || k.use === 'sig') && (!k.alg || k.alg === header.alg))
  if (!key) throw invalid
  const signingKey = createPublicKey({ key: { kty: 'RSA', n: required(key.n), e: required(key.e) }, format: 'jwk' })
  if (!verify('RSA-SHA256', Buffer.from(head + '.' + body), signingKey, Buffer.from(signature, 'base64url'))) {
    throw invalid
  }
  const claims: unknown = JSON.parse(Buffer.from(body, 'base64url').toString())
  const now = Date.now() / 1000
  if (!object(claims) || claims.iss !== issuer ||
    !(claims.aud === client || (Array.isArray(claims.aud) && claims.aud.length === 1 && claims.aud[0] === client)) ||
    (claims.azp !== undefined && claims.azp !== client) ||
    typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp <= now ||
    (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > now)) ||
    (nonce !== undefined && claims.nonce !== nonce)) throw invalid
  return { subject: required(claims.sub), email: typeof claims.email === 'string' ? claims.email : undefined }
}

async function requestGrant(client: string, fields: Record<string, string>, signal: AbortSignal,
  prior?: Identity | Grant, nonce?: string): Promise<Grant> {
  const reply = await json(accounts + '/oauth/token', {
    method: 'POST', body: new URLSearchParams({ client_id: client, resource: api, ...fields }),
  }, signal)
  const scopes = reply.scope === undefined && nonce === undefined && prior && 'scopes' in prior
    ? prior.scopes : required(reply.scope).split(/\s+/)
  const expires = typeof reply.expires_in === 'number' ? Date.now() + reply.expires_in * 1000 : NaN
  if (required(reply.token_type).toLowerCase() !== 'bearer' || !Number.isSafeInteger(expires) || expires <= Date.now()
    || !scopes.includes(direct) || !scopes.includes(invoke)) throw new Error('ChatGPT plan permission missing.')
  const id = nonce === undefined && prior && reply.id_token === undefined
    ? prior : await identity(required(reply.id_token), client, nonce, signal)
  if (prior && (prior.subject !== id.subject || prior.client !== client)) throw new Error('Account changed.')
  const email = id.email ?? prior?.email
  const access = required(reply.access_token)
  if (access.startsWith('sk-')) throw new Error('Expected a ChatGPT plan grant.')
  return { client, subject: id.subject, ...(email ? { email } : {}),
    access, refresh: required(reply.refresh_token), expires, scopes }
}

export async function exchange(attempt: Attempt, params: URLSearchParams, signal: AbortSignal, prior?: Identity) {
  if (params.get('state') !== attempt.state || params.has('error') ||
    ['state', 'client_id', 'code'].some(k => params.getAll(k).length > 1)) throw new Error('Invalid callback.')
  const client = required(params.get('client_id') ?? prior?.client)
  if (client === initialClient || (prior && prior.client !== client)) throw new Error('Invalid client.')
  return requestGrant(client, {
    grant_type: 'authorization_code', code: required(params.get('code')),
    code_verifier: attempt.verifier, redirect_uri: attempt.callback,
  }, signal, prior, attempt.nonce)
}

export function renew(grant: Grant, signal: AbortSignal) {
  return requestGrant(grant.client, { grant_type: 'refresh_token', refresh_token: grant.refresh }, signal, grant)
}

export async function revoke(grant: Grant) {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise(resolve => setTimeout(resolve, 500))
    const response = await fetch(accounts + '/oauth/revoke', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      body: new URLSearchParams({ token: grant.refresh, token_type_hint: 'refresh_token', client_id: grant.client }),
    }).catch(() => undefined)
    if (response?.status === 200) return
    if (response && response.status < 500) break
  }
  throw new Error('ChatGPT could not confirm revocation.')
}

export async function discover(grant: Grant, signal: AbortSignal) {
  const { models } = await json(api + '/models', { headers: { Authorization: 'Bearer ' + grant.access } }, signal)
  if (!Array.isArray(models)) throw new Error('Invalid ChatGPT catalog.')
  const seen = new Set<string>()
  const result: PlanModel[] = []
  let invalidWindows = 0
  for (const entry of models) {
    if (!object(entry) || entry.visibility !== 'list') continue
    const id = required(entry.slug)
    if (seen.has(id)) throw new Error('Duplicate ChatGPT model.')
    seen.add(id)
    // Reject only the malformed route. A bad limit must not invalidate unrelated models.
    // 窗口数据异常时只隔离该模型，其他模型仍可使用。
    let window: PlanModel['window']
    try { window = readWindow(entry) }
    catch {
      invalidWindows++
      continue
    }
    result.push({ id, name: required(entry.display_name), description: id, window, tiers: readTiers(entry) })
  }
  return { models: result, invalidWindows }
}

export function readGrant(value: unknown): Grant {
  if (!object(value) || !Array.isArray(value.scopes) || !value.scopes.includes(direct)
    || !value.scopes.includes(invoke) || !value.scopes.every(v => typeof v === 'string')
    || typeof value.expires !== 'number' || !Number.isSafeInteger(value.expires) ||
    required(value.access).startsWith('sk-')) throw new Error('Invalid stored ChatGPT grant.')
  return { client: required(value.client), subject: required(value.subject),
    ...(typeof value.email === 'string' ? { email: value.email } : {}), expires: value.expires,
    scopes: value.scopes, access: required(value.access), refresh: required(value.refresh) }
}
