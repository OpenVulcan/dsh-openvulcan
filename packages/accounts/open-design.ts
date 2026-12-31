import { createHash } from 'node:crypto'
import type { Credential } from '@earendil-works/pi-ai'
import { boundedJSON } from '../extensions/http.ts'
import { deviceResponse } from './device-response.ts'
import { setTimeout as delay } from 'node:timers/promises'
import type { Provider } from '@earendil-works/pi-ai'
import { object } from '../provider-chatgpt/protocol.ts'
import manifest from '../openvulcan/package.json' with { type: 'json' }

const devices = 'https://amr-api.open-design.ai/api/v1/cli/device-authorizations'
const invalid = () => new Error('Invalid OpenDesign device authorization.')
const text = (value: unknown): value is string => typeof value === 'string' && !!value.trim() &&
  value.length <= 4096 && !/[\u0000-\u001f\u007f]/.test(value)

async function request(path: string, body: unknown, signal: AbortSignal) {
  const res = await fetch(devices + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]), redirect: 'error', cache: 'no-store',
  })
  return deviceResponse(res)
}

// Bind the browser challenge to the device. Only the runtime key may reach inference.
// 浏览器授权必须匹配发起登录的设备。推理服务只能收到运行密钥。
export const designLogin: NonNullable<Provider['auth']['oauth']> = {
  name: 'OpenDesign',
  async login({ signal, notify }) {
    const d = await request('', { cliVersion: manifest.version, host: 'OpenVulcan', profile: 'prod' }, signal)
    const { deviceId, deviceSecret, activationUrl, userCode, pollIntervalSeconds: interval, expiresAt } = d
    if (d.status !== 'pending' || !text(deviceId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(deviceId)
      || !text(deviceSecret) || !text(activationUrl) || !text(userCode) || !text(expiresAt)
      || typeof interval !== 'number' || !Number.isInteger(interval) || interval < 1 || interval > 60) throw invalid()
    const url = new URL(activationUrl)
    const lifetime = Math.min(900000, Date.parse(expiresAt) - Date.now())
    if (url.origin !== 'https://open-design.ai' || url.pathname !== '/cloud/cli/activate' || url.username ||
        url.password || url.hash || url.searchParams.size !== 2 || url.searchParams.get('deviceId') !== deviceId ||
        url.searchParams.get('userCode') !== userCode || !(lifetime > 0)) throw invalid()
    const stop = AbortSignal.any([signal, AbortSignal.timeout(lifetime)])
    notify({ type: 'device_code', verificationUri: url.href, userCode, intervalSeconds: interval })
    for (;;) {
      await delay(interval * 1000, undefined, { signal: stop })
      const result = await request('/' + deviceId + '/token', { deviceSecret }, stop)
      if (result.status === 'pending') continue
      const { controlKey, runtimeKey, user } = result
      if (result.status !== 'approved' || !object(user) || !text(user.id) || !text(user.email) ||
          !text(controlKey) || !text(runtimeKey) || controlKey === runtimeKey) throw invalid()
      stop.throwIfAborted()
      return { type: 'oauth', access: runtimeKey, refresh: '', expires: Number.MAX_SAFE_INTEGER,
        controlKey, userId: user.id, email: user.email }
    }
  },
  async refresh() { throw new Error('Sign in to OpenDesign again.') },
  async toAuth(auth) {
    if (!text(auth.access) || !text(auth.controlKey) || auth.controlKey === auth.access) throw invalid()
    return { apiKey: auth.access }
  },
}

export const designBase = 'https://amr-link.open-design.ai/v1'

export function designKey(auth?: Credential) {
  if (auth?.type === 'api_key' && text(auth.key)) return auth.key
  if (auth?.type === 'oauth' && text(auth.access) && text(auth.controlKey) && auth.controlKey !== auth.access &&
    auth.expires > Date.now()) return auth.access
}

export type DesignKind = 'chat' | 'image' | 'video'
type Grants = ReadonlyMap<string, DesignKind>
const listings = new Map<string, { expires: number; result: Promise<Grants | undefined> }>()

// Only the authenticated default catalog reflects the current grant. Never ask for ?all=true.
// 仅无附加参数的认证目录代表当前凭据的权限。缓存只保存摘要和授权模型，不保存原始响应。
async function discover(key: string): Promise<Grants> {
  const response = await fetch(designBase + '/models', {
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000), redirect: 'error', cache: 'no-store',
  })
  if (!response.ok) { await response.body?.cancel(); throw new Error('OpenDesign listing unavailable.') }
  const body = await boundedJSON(response)
  if (!object(body) || !Array.isArray(body.data)) throw new Error('Invalid OpenDesign listing.')
  const grants = new Map<string, DesignKind>()
  for (const item of body.data) {
    if (!object(item) || item.enabled !== true || typeof item.id !== 'string' ||
      !/^[a-zA-Z0-9._/-]{1,128}$/.test(item.id) || (item.kind !== 'chat' && item.kind !== 'image' && item.kind !== 'video')) continue
    grants.set(item.id, item.kind)
  }
  return grants
}

export function designModels(key?: string): Promise<Grants | undefined> {
  if (!key) return Promise.resolve(undefined)
  const digest = createHash('sha256').update(key).digest('hex')
  const cached = listings.get(digest)
  if (cached && cached.expires > Date.now()) return cached.result
  for (const [id, entry] of listings) if (entry.expires <= Date.now()) listings.delete(id)
  if (listings.size >= 128) listings.delete(listings.keys().next().value!)
  const entry = { expires: Date.now() + 300_000, result: discover(key).catch(() => {
    entry.expires = Date.now() + 15_000
    return undefined
  }) }
  listings.set(digest, entry)
  return entry.result
}

export async function requireDesignModel(key: string | undefined, model: string, kind: DesignKind) {
  const listing = await designModels(key)
  if (!listing || listing.get(model) !== kind) throw new Error('OpenDesign model unavailable for this account.')
}
