import type { Directory } from '../harness/directory.ts'
import type { Brand } from '../model-manager/brands.ts'
import { savedLevel } from '../model-manager/levels.ts'
import { detectionPath, defaults, validPreferences, type Preferences, type Progress, type Round, type Target } from './contracts.ts'
import type { DetectionText } from './locales.ts'

export interface Route {
  account: string
  label: string
  targets: (Target & { name: string; vision?: boolean })[]
}
export interface Entry { id: string; name: string; routes: Route[] }

export function detectionEntries(brands: Brand[], original: string, levels?: Readonly<Record<string, string>>,
  host?: Directory['default']): Entry[] {
  return brands.flatMap(brand => brand.services.flatMap(service => {
    const routes = service.routes.flatMap(({ group, label }) => {
      const targets = group.models.flatMap(row => {
        if (!row.available || row.accountEnabled === false || row.serviceHidden || !row.visible ||
            row.inputModalities && !row.inputModalities.includes('text')) return []
        const provider = row.routeProvider ?? group.id
        return [{ provider, model: row.id, name: row.name, ...(row.inputModalities?.includes('image') && { vision: true }),
          effort: savedLevel({ provider, model: row.id }, row.reasoning, levels, host) }]
      })
      return targets.length ? [{ account: group.id, label: label || original, targets }] : []
    })
    const name = service.name === brand.name ? brand.name : brand.name + ' · ' + service.name
    return routes.length ? [{ id: service.id, name, routes }] : []
  }))
}

export function routesFor(entry: Entry, ids: string[]) {
  return entry.routes.filter(route => ids.every(id => route.targets.some(row => row.model === id)))
}

// One instance belongs to the DSH client. Disabling the subplugin removes all model actions.
// 状态按宿主客户端隔离，停用子插件时同步移除模型表操作。
export class DetectionLink {
  private listeners = new Set<() => void>()
  private current?: DetectionText
  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn) } }
  snapshot = () => this.current
  set(t?: DetectionText) {
    this.current = t
    for (const fn of this.listeners) fn()
  }
}

export const preferenceKey = 'openvulcan.detection.preferences'
export async function detectionInputs() {
  return new Map<string, readonly string[]>(await send({ action: 'inputs' }))
}
export async function referenceBytes(): Promise<number | undefined> {
  const { bytes } = await send({ action: 'cache' })
  if (Number.isSafeInteger(bytes) && bytes >= 0) return bytes
}
export function preferences(): Preferences {
  try {
    const stored = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null')
    if (validPreferences(stored)) return { mode: stored.mode ?? 'text', count: stored.count, parallel: stored.parallel ?? defaults.parallel, timeout: stored.timeout, source: stored.source }
  } catch { /* Device storage is optional. */ }
  return defaults
}

async function send(payload: object) {
  const response = await fetch(detectionPath, { method: 'POST', cache: 'no-store', redirect: 'error',
    headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000) })
  if (response.status === 409) return { error: 'busy' }
  if (!response.ok) throw new Error('Detection unavailable')
  return response.json()
}

export async function testModel({ provider, model, effort }: Target, settings: Preferences,
  signal: AbortSignal, update: (progress: Progress) => void): Promise<Progress> {
  signal.throwIfAborted()
  const { id, error } = await send({ action: 'start', confirmed: true, provider, model, effort, settings })
  if (!id) return { phase: 'done', completed: 0, error: error || 'unavailable' }
  let finished = false
  let stopping: Promise<Progress | undefined> | undefined
  let latest: Progress = { phase: 'loading', preparing: 'verifyModel', completed: 0 }
  const cancel = () => {
    if (!finished) stopping ??= send({ action: 'cancel', id }).catch(() => undefined)
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (!signal.aborted) {
      const progress: Progress = await send({ action: 'status', id })
      latest = progress
      if (progress.phase === 'done') { finished = true; return progress }
      if (!signal.aborted) update(progress)
      await new Promise(resolve => setTimeout(resolve, 450))
    }
    cancel()
    const snapshot = await stopping ?? latest
    if (snapshot.phase === 'done') return snapshot
    const stopped = (round: Round): Round => {
      if (round.phase === 'done' || round.phase === 'skipped') return round
      if (round.phase === 'pending') return { ...round, phase: 'skipped' }
      const samples = round.samples?.map(s => s.elapsedMs != null ? s :
        { ...s, state: s.state === 'pending' ? 'skipped' as const : 'cancelled' as const })
      return { ...round, samples, phase: 'done', error: 'cancelled' }
    }
    const pair = snapshot.comparison
    return { ...snapshot, ...stopped(snapshot),
      comparison: pair && { text: stopped(pair.text), image: stopped(pair.image) } }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}
