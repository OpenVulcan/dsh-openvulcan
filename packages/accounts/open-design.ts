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
  if (!res.ok || !res.body) { await res.body?.cancel(); throw invalid() }
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = res.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if ((size += value.byteLength) > 65536) throw invalid()
      chunks.push(value)
    }
  } finally { await reader.cancel() }
  const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!object(data)) throw invalid()
  return data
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
