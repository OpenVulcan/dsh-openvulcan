import type { Context } from '@deepseek-ai/cordis'
import { requestModelListing, type ListingView, type ModelListing } from '@deepseek-ai/dsh-llm-deepseek'
import { object } from '../provider-chatgpt/protocol.ts'
import { platformId, platformKey } from './deepseek.ts'
import { accountListing, type Profile } from './store.ts'

type Auth = { headers: Readonly<Record<string, string>>; revoked: AbortSignal }
type Settings = { url: string; timeoutMs: number }

function stored(value: unknown, url: string): ModelListing | undefined {
  if (!object(value) || value.version !== 1 || value.url !== url || !object(value.listing)) return
  const { entries, skipped } = value.listing
  if (!Array.isArray(entries) || !entries.length || typeof skipped !== 'number' ||
      !entries.every(e => object(e) && typeof e.id === 'string' && object(e.requirement) &&
        object(e.capabilities) && typeof e.capabilities.usable === 'boolean' &&
        (!e.capabilities.usable || (object(e.capabilities.facts) && Array.isArray(e.capabilities.facts.inputModalities))))) return
  return { entries, skipped }
}

// Host-owned routes keep their lifecycle. Additional accounts use the same DSH
// decoder and resolution rules without starting an independent refresh timer.
// 宿主原账号维持原生命周期。附加账号沿用 DSH 解析和准入规则，不启动定时拉取。
export function deepSeekDirectory(ctx: Context, row: Profile, settings: Settings,
  credential: (url: string) => Promise<Auth | undefined>, signal: AbortSignal, changed: () => void, legacyBinding?: string) {
  let current: ListingView | undefined
  let pending: Promise<boolean> | undefined
  let generation = 0
  async function load(refresh: boolean, epoch: number) {
    const snapshot = await accountListing(ctx.credentials, row, legacyBinding)
    signal.throwIfAborted()
    const configured = row.provider === platformId
      ? (await ctx.credentials.describeRecord(platformKey(row.id))).configured : !!snapshot.auth
    const previous = stored(snapshot.listing, settings.url)
    if (epoch !== generation) return false
    const base = { authenticated: configured, listing: configured ? previous : undefined }
    if (!configured || (!refresh && snapshot.listing !== undefined)) {
      current = base
      return !!base.listing
    }
    let auth: Auth | undefined
    let listing: ModelListing
    try {
      auth = await credential(settings.url)
      if (!auth || epoch !== generation) return false
      const stop = AbortSignal.any([signal, auth.revoked, AbortSignal.timeout(settings.timeoutMs)])
      listing = await requestModelListing(settings.url, auth.headers, stop)
      stop.throwIfAborted()
    } catch {
      if (signal.aborted || auth?.revoked.aborted || epoch !== generation) return false
      current = base
      if (snapshot.listing === undefined) await snapshot.save(null)
      ctx.logger.warn('Cannot refresh DeepSeek model catalog.')
      return false
    }
    if (epoch !== generation) return false
    await snapshot.save({ version: 1, url: settings.url, listing })
    signal.throwIfAborted()
    if (epoch !== generation || auth.revoked.aborted) return false
    current = { authenticated: true, listing }
    changed()
    return true
  }
  function start(refresh: boolean) {
    const epoch = generation
    return pending ??= load(refresh, epoch).finally(() => {
      if (epoch === generation) pending = undefined
    })
  }
  return {
    current: () => current,
    async view() {
      if (!current) await start(false)
      signal.throwIfAborted()
      return current
    },
    refresh: () => start(true),
    reset() { generation++; pending = undefined; current = undefined },
  }
}
