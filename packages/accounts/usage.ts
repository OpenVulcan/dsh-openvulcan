import { credentialKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { builtinProviders } from '@earendil-works/pi-ai/providers/all'
import type { OAuthCredential } from '@earendil-works/pi-ai'
import { object } from '../provider-chatgpt/protocol.ts'
import { codexId, type Quota } from './contracts.ts'
import { isolated, type Profile } from './store.ts'

const key = credentialKey('llm-pi-ai', codexId)
const endpoint = 'https://chatgpt.com/backend-api/wham/usage'
type Store = Pick<CredentialProvider, 'listRecords' | 'readRecord' | 'modifyRecord' | 'deleteRecord'>
export class CodexLoginRequired extends Error {}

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
    !text(value.accountId) || !positive(value.expires)) throw new CodexLoginRequired()
  return value as OAuthCredential & { accountId: string }
}

// Only the selected pi-ai Codex grant may authorize this request. Refresh inside
// the same credential lock as inference, never with an API key or ChatGPT grant.
// 只按所选 Codex 路由取凭据，在推理共用的凭据锁内刷新，禁止跨账号借用授权。
export async function codexUsage(store: Store, row: Profile | undefined, signal: AbortSignal) {
  if (row && row.provider !== codexId) throw new CodexLoginRequired()
  const isolatedStore = row && isolated(store, row)
  async function read() {
    if (row && isolatedStore) return grant(await isolatedStore.read(row.id))
    const record = await store.readRecord(key)
    return grant(record?.kind === 'grant' ? record.payload : undefined)
  }
  const current = await read()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(15000)])
  async function rotate(input: unknown) {
    const auth = grant(input)
    if (auth.accountId !== current.accountId) throw new CodexLoginRequired()
    if (auth.expires > Date.now()) return auth
    const oauth = builtinProviders().find(p => p.id === codexId)?.auth?.oauth
    if (!oauth) throw new CodexLoginRequired()
    const renewed = grant(await oauth.refresh(auth, deadline))
    if (renewed.accountId !== current.accountId) throw new CodexLoginRequired()
    return renewed
  }
  const expired = current.expires <= Date.now()
  if (expired) {
    if (row && isolatedStore) await isolatedStore.modify(row.id, rotate)
    else await store.modifyRecord(key, async record => {
      if (record?.kind !== 'grant') throw new CodexLoginRequired()
      return { kind: 'grant', payload: JSON.parse(JSON.stringify(await rotate(record.payload))) }
    })
  }
  const auth = expired ? await read() : current
  if (auth.accountId !== current.accountId || auth.expires <= Date.now()) throw new CodexLoginRequired()
  const response = await fetch(endpoint, {
    headers: { Authorization: 'Bearer ' + auth.access, 'ChatGPT-Account-Id': auth.accountId, Accept: 'application/json' },
    signal: deadline, cache: 'no-store', redirect: 'error',
  })
  if (response.status === 401 || response.status === 403) throw new CodexLoginRequired()
  if (!response.ok) throw new Error('Codex usage unavailable.')
  const quota = parseUsage(await response.json())
  if ((await read()).accountId !== auth.accountId) throw new CodexLoginRequired()
  return quota
}
