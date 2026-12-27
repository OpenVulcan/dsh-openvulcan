import { createHash, randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { CredentialStore, OAuthCredential, Provider } from '@earendil-works/pi-ai'
import { object } from '../provider-chatgpt/protocol.ts'
import { deviceResponse } from './device-response.ts'

const client = '659cf4c1-615c-45f6-a5f6-4bf15eb476e5'
export const miniMaxOrigins = { minimax: 'https://api.minimax.io', 'minimax-cn': 'https://api.minimaxi.com' } as const
export type MiniMaxRegion = keyof typeof miniMaxOrigins
export function isMiniMax(id: string): id is MiniMaxRegion {
  return Object.hasOwn(miniMaxOrigins, id)
}

const invalid = () => new Error('MiniMax device authorization failed.')
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && !/[\x00-\x1f\x7f]/.test(v)
const expiry = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > Date.now()

export function miniMaxGrant(value: unknown, id: string): value is OAuthCredential {
  return object(value) && value.type === 'oauth' && isMiniMax(id) && value.region === id &&
    text(value.access) && text(value.refresh) && Number.isSafeInteger(value.expires)
}

// MiniMax uses user_code (not device_code) for the exchange and absolute Unix
// milliseconds for expired_in. Region is fixed before starting authorization.
// MiniMax 使用 user_code 换取令牌，expired_in 是绝对毫秒时间戳。地区在授权前固定。
export function miniMaxLogin(id: MiniMaxRegion): NonNullable<Provider['auth']['oauth']> {
  const resource = miniMaxOrigins[id]
  const domain = new URL(resource).hostname.slice('api.'.length)
  async function post(path: string, form: Record<string, string>, signal: AbortSignal) {
    const response = await fetch('https://account.' + domain + '/oauth2/' + path, {
      method: 'POST', body: new URLSearchParams({ client_id: client, ...form }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), redirect: 'error', cache: 'no-store',
    })
    const data = await deviceResponse(response)
    if (data.base_resp != null && (!object(data.base_resp) || data.base_resp.status_code !== 0)) throw invalid()
    signal.throwIfAborted()
    return data
  }
  function token(data: Record<string, unknown>, prior?: OAuthCredential): OAuthCredential {
    const { access_token: access, expired_in: expires, resource_url: origin } = data
    const refresh = data.refresh_token ?? prior?.refresh
    if (data.status !== 'success' || !expiry(expires) || !text(access) || !text(refresh) ||
        (origin != null && (!text(origin) || origin.replace(/\/+$/, '') !== resource))) throw invalid()
    return { type: 'oauth', region: id, access, refresh, expires }
  }
  return {
    name: 'MiniMax Token Plan',
    async login({ signal, notify }) {
      const verifier = randomBytes(48).toString('base64url')
      const state = randomBytes(32).toString('hex')
      const data = await post('device/code', {
        state, scope: 'openid profile coding_plan', code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      }, signal)
      const { user_code: code, verification_uri: uri, expired_in: expires, interval } = data
      const url = text(uri) && URL.parse(uri)
      if (!url || url.origin !== 'https://platform.' + domain || url.username || url.password ||
          data.state !== state || !text(code) || !expiry(expires) || typeof interval !== 'number' ||
          !Number.isSafeInteger(interval) || interval < 0 || interval > 60000) throw invalid()
      const wait = interval || 3000
      const stop = AbortSignal.any([signal, AbortSignal.timeout(Math.max(0, Math.min(900000, expires - Date.now())))])
      notify({ type: 'device_code', verificationUri: url.href, userCode: code, intervalSeconds: wait / 1000 })
      for (;;) {
        await delay(wait, undefined, { signal: stop })
        if (Date.now() >= expires) throw invalid()
        const result = await post('token', { grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          user_code: code, code_verifier: verifier }, stop)
        if (result.status !== 'pending') return token(result)
      }
    },
    async refresh(auth, signal) {
      if (!miniMaxGrant(auth, id)) throw invalid()
      return token(await post('token', { grant_type: 'refresh_token', refresh_token: auth.refresh }, signal), auth)
    },
    async toAuth(auth) {
      if (!miniMaxGrant(auth, id) || !expiry(auth.expires)) throw invalid()
      return { headers: { Authorization: 'Bearer ' + auth.access } }
    },
  }
}

// Quota and plan tools rotate under the same per-account lock as pi-ai.
// 用量和套餐工具与推理共用同一个账号锁，避免并发消耗刷新令牌。
export async function miniMaxToken(store: CredentialStore, account: string, id: MiniMaxRegion, signal: AbortSignal) {
  let grant = await store.read(account)
  if (!miniMaxGrant(grant, id)) throw invalid()
  if (grant.expires <= Date.now()) {
    grant = await store.modify(account, async current => {
      if (!miniMaxGrant(current, id)) throw invalid()
      return current.expires > Date.now() ? undefined : miniMaxLogin(id).refresh(current, signal)
    })
  }
  if (!miniMaxGrant(grant, id) || !expiry(grant.expires)) throw invalid()
  return grant.access
}
