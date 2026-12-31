import { createHash } from 'node:crypto'
import type { Credential } from '@earendil-works/pi-ai'
import { boundedJSON } from '../extensions/http.ts'
import { deviceResponse } from './device-response.ts'
import { setTimeout as delay } from 'node:timers/promises'
import type { Provider } from '@earendil-works/pi-ai'
import { object } from '../provider-chatgpt/protocol.ts'
import type { ModelSpec } from '../model-catalog/runtime.ts'
import { designAudioInput } from '../media/design-audio.ts'
import { verifiedDesignInput } from '../media/design-input.ts'
import { directInputs, type DirectInput } from './contracts.ts'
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
export interface DesignGrants {
  models: ReadonlyMap<string, DesignKind>
  inputs: ReadonlyMap<string, readonly DirectInput[]>
  withoutImage: ReadonlySet<string>
}

// Only the authenticated default catalog reflects the current grant. Never ask for ?all=true.
// 仅无附加参数的认证目录代表当前凭据的权限。缓存只保存摘要和授权模型，不保存原始响应。
async function discover(key: string): Promise<DesignGrants> {
  const response = await fetch(designBase + '/models', {
    headers: { Authorization: 'Bearer ' + key, Accept: 'application/json' },
    signal: AbortSignal.timeout(8000), redirect: 'error', cache: 'no-store',
  })
  if (!response.ok) { await response.body?.cancel(); throw new Error('OpenDesign listing unavailable.') }
  const body = await boundedJSON(response)
  if (!object(body) || !Array.isArray(body.data)) throw new Error('Invalid OpenDesign listing.')
  return parseGrants(body.data)
}

function parseGrants(rows: unknown[]): DesignGrants {
  const models = new Map<string, DesignKind>()
  const allowed = new Map<string, DirectInput[]>()
  const withoutImage = new Set<string>()
  for (const item of rows) {
    if (!object(item) || item.enabled !== true || typeof item.id !== 'string' ||
      !/^[a-zA-Z0-9._/-]{1,128}$/.test(item.id) || (item.kind !== 'chat' && item.kind !== 'image' && item.kind !== 'video')) continue
    models.set(item.id, item.kind)
    const inputs = object(item.architecture) && item.architecture.input_modalities
    if (item.kind !== 'chat' || !Array.isArray(inputs)) continue
    allowed.set(item.id, directInputs.filter(kind => inputs.includes(kind)))
    // Some workspaces omit the input list. Only narrow an explicit text model.
    // 部分账号没有返回输入列表，仅在明确声明文本且不含图像时收窄能力。
    if (inputs.includes('text') && !inputs.includes('image')) withoutImage.add(item.id)
  }
  return { models, inputs: allowed, withoutImage }
}

export function designListing<T>(load: (key: string) => Promise<T>) {
  const listings = new Map<string, { expires: number; result: Promise<T | undefined> }>()
  return (key?: string, force = false): Promise<T | undefined> => {
    if (!key) return Promise.resolve(undefined)
    const digest = createHash('sha256').update(key).digest('hex')
    const cached = listings.get(digest)
    if (!force && cached && cached.expires > Date.now()) return cached.result
    for (const [id, entry] of listings) if (entry.expires <= Date.now()) listings.delete(id)
    if (listings.size >= 128) listings.delete(listings.keys().next().value!)
    const entry = { expires: Date.now() + 300_000, result: load(key).catch(() => {
      entry.expires = Date.now() + 15_000
      return undefined
    }) }
    listings.set(digest, entry)
    return entry.result
  }
}

// The listing is a display snapshot. Execution still enforces the live grant.
// 展示清单只保留模型及输入类型。实际调用仍需经过独立的权限校验。
export function serializeDesign(grants: DesignGrants) {
  return { version: 1, models: [...grants.models].map(([id, kind]) => ({
    id, kind, inputs: grants.inputs.get(id) ?? [], withoutImage: grants.withoutImage.has(id),
  })) }
}

export function restoreDesign(value: unknown): DesignGrants | undefined {
  if (!object(value) || value.version !== 1 || !Array.isArray(value.models)) return
  const rows = value.models.flatMap(row => {
    if (!object(row) || !Array.isArray(row.inputs) || typeof row.withoutImage !== 'boolean') return []
    const inputs = directInputs.filter(i => (row.inputs as unknown[]).includes(i))
    return [{ id: row.id, kind: row.kind, enabled: true,
      architecture: { input_modalities: row.withoutImage ? ['text', ...inputs] : inputs } }]
  })
  const grants = parseGrants(rows)
  return grants.models.size === value.models.length ? grants : undefined
}

export const designGrants = designListing(discover)

export async function designModels(key?: string) {
  return (await designGrants(key))?.models
}

export function designGranted(grants: DesignGrants | undefined, model: string, kind: DesignKind | 'audio', spec?: ModelSpec) {
  if (kind === 'audio') return spec?.id === model && !!designAudioInput(spec) && grants?.models.get(model) === 'chat' && grants.inputs.get(model)?.includes('audio') === true
  return grants?.models.get(model) === kind
}

export function designInputs(grants: DesignGrants | undefined, spec: ModelSpec | undefined) {
  if (!spec) return []
  const { id } = spec
  if (grants?.models.get(id) !== 'chat') return []
  return (grants.inputs.get(id) ?? []).filter(kind => verifiedDesignInput(spec, kind))
}

export async function requireDesignModel(key: string | undefined, model: string, kind: DesignKind | 'audio', spec?: ModelSpec) {
  if (!designGranted(await designGrants(key), model, kind, spec)) throw new Error('OpenDesign model unavailable for this account.')
}
