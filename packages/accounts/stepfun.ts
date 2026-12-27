import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import plugin from '../openvulcan/package.json' with { type: 'json' }
import { object } from '../provider-chatgpt/protocol.ts'
import { deviceResponse } from './device-response.ts'
import { isStepPlan } from './contracts.ts'

const loginLimit = 600_000

// Step Code exchanges a browser approval for an API key. Only the opaque flow ID goes into the browser.
// Step Code 在网页批准后签发 API 密钥。浏览器只接收流程编号。
export async function stepLogin(id: string, signal: AbortSignal, present: (url: string) => void) {
  if (!isStepPlan(id)) throw new Error('Unsupported Step Plan region.')
  const cn = id === 'stepfun-plan-cn'
  const origin = cn ? 'https://platform.stepfun.com' : 'https://platform.stepfun.ai'
  const token = randomBytes(32).toString('hex')
  const session = AbortSignal.any([signal, AbortSignal.timeout(loginLimit)])
  async function request(path: string, active: AbortSignal, body?: string) {
    const response = await fetch(origin + '/api/stdhttp/v1/cli-login/' + path, {
      method: body ? 'POST' : 'GET', redirect: 'error', body,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      signal: AbortSignal.any([active, AbortSignal.timeout(15_000)]),
    })
    if (!body && (response.status === 408 || response.status === 429 || response.status >= 500)) {
      await response.body?.cancel()
      return
    }
    const data = await deviceResponse(response)
    if (data.status !== undefined && data.status !== 0) throw new Error('Step Plan authorization failed.')
    return data
  }
  const init = await request('init', session, JSON.stringify({ profile: cn ? 'step_plan' : 'step_plan_oversea', origin,
    client: { name: 'openvulcan', version: plugin.version, platform: process.platform + '-' + process.arch } }))
  if (!init) throw new Error('Missing Step Plan authorization.')
  const { flow_id: flow, expires_at: expires, poll_interval_sec: interval } = init
  const ttl = typeof expires === 'number' ? expires * 1000 - Date.now() : 0
  if (typeof flow !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(flow) || flow === '.' || flow === '..' ||
    typeof interval !== 'number' || !Number.isFinite(interval) || interval < 1 || !Number.isFinite(ttl) || ttl <= 0) {
    throw new Error('Invalid Step Plan authorization.')
  }
  const active = AbortSignal.any([session, AbortSignal.timeout(Math.ceil(Math.min(loginLimit, ttl)))])
  active.throwIfAborted()
  present(origin + '/cli-login-remote?flow_id=' + flow)
  for (;;) {
    await sleep(Math.min(interval, 60) * 1000, undefined, { signal: active })
    const data = await request('poll/' + flow, active)
    active.throwIfAborted()
    if (!data || data.state === 'pending') continue
    if (data.state === 'ready' && object(data.credential) && typeof data.credential.api_key === 'string') {
      const key = normalizeApiKey(data.credential.api_key)
      if (key.ok) return key.value
    }
    throw new Error('Step Plan authorization declined or invalid.')
  }
}
