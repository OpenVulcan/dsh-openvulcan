import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, credentialRef, isCredentialRefName, normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import { sources, type Source } from '../accounts/native.ts'
import { officialId } from '../accounts/deepseek.ts'
import { studioId, studioOrigin } from '../accounts/studio.ts'
import { accountRecords, isolated, type Profile } from '../accounts/store.ts'
import { mediaAccountEnabled } from './access.ts'
import { inputEvidence } from '../model-catalog/runtime.ts'
import { designServices } from './open-design.ts'
import { section } from '../core/catalog.ts'
import type { Catalog } from '../model-catalog/runtime.ts'
import { object } from '../provider-chatgpt/protocol.ts'
import { parseManifest, type Delta, type LocalInfo, type Rule, type Target } from './manifest.ts'

type CatalogSource = Pick<Catalog, 'info'>
interface Binding { key: string; binding: string }
interface Stored { manifest: LocalInfo['manifest']; bindings: Record<string, Binding> }
export interface Account extends Target { source: Source; profile?: Profile; binding: string }
export interface Resolved {
  designAudio?: import('./design-audio.ts').AudioProtocol
  designFormats?: import('./design-audio.ts').AudioFormat[]
  designVideoRead?: boolean
  unverified?: boolean
  designImage?: import('./design-images.ts').ImageSpec
  designVideo?: import('./design-video.ts').VideoSpec
  design?: import('./design-plans.ts').Generation
  stepAudio?: true; dashScope?: true; rhythmVideo?: true; rule: Rule; key: string; account?: Account
}

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function snapshot(ctx: Context) {
  const settings = ctx.settings.describe({ redactSecrets: true }).find(s => s.ns === section)
  if (!settings || !object(settings.value)) throw new Error('Model settings unavailable.')
  const value = settings.value.mediaManifest
  let state: Stored = { manifest: { version: 1, routes: [] }, bindings: {} }
  if (value !== undefined && value !== '') {
    if (typeof value !== 'string') throw new Error('Invalid local media settings.')
    state = JSON.parse(value)
    parseManifest(state.manifest)
    for (const rule of state.manifest.routes) {
      const pinned = state.bindings[rule.id]
      if (!pinned || !/^local-media\/[a-f0-9-]{36}$/.test(pinned.key) || !/^[a-f0-9]{64}$/.test(pinned.binding)) {
        throw new Error('Invalid local media binding.')
      }
    }
  }
  const preferences = object(settings.value.mediaModels) ? settings.value.mediaModels : {}
  const entries = object(settings.value.mediaEntries) ? settings.value.mediaEntries : {}
  const excluded = object(settings.value.mediaExcluded) ? settings.value.mediaExcluded : {}
  const defaults = object(settings.value.mediaPreferences) ? settings.value.mediaPreferences : {}
  return { ...state, revision: settings.revision, ns: settings.ns, preferences, entries, excluded, defaults }
}

// The base path and credentials come only from the selected, live DSH service.
// 基础路径和凭据只能取自选中的 DSH 服务，不能由清单指定。
function base(source: Source) {
  const url = URL.parse(source.gateway?.baseURL ?? source.mediaBase ?? '')
  if (!source.key || !url || url.username || url.password || url.search || url.hash ||
    Object.keys(source.config.headers ?? {}).length || url.origin !== source.endpoint ||
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)))) return
  return { origin: url.origin, basePath: url.pathname.replace(/\/+$/, '') + '/' }
}

// Scope the index to one directory build. Calls must still resolve their own live credentials.
// 索引只在一次目录构建内复用，实际调用仍单独读取当前凭据。
export async function mediaIndex(ctx: Context, catalog?: CatalogSource) {
  const all = sources(ctx, catalog)
  return { all, ...await accountRecords(ctx.credentials, all) }
}
export type MediaIndex = Awaited<ReturnType<typeof mediaIndex>>

export async function mediaAccounts(ctx: Context, catalog: CatalogSource | undefined, provider?: string, index?: MediaIndex) {
  const { all, rows, names } = index ?? await mediaIndex(ctx, catalog)
  const result: Account[] = []
  for (const source of all) {
    if (provider && source.id !== provider) continue
    const address = base(source)
    if (!address || all.filter(s => s.id === source.id).length !== 1) continue
    const binding = hash([source.binding, source.reference, source.environment, address])
    const common = { ...address, provider: source.id, name: source.name, source, binding }
    const ref = source.reference ?? source.environment
    if (!source.managed && mediaAccountEnabled(ctx, source.id)) {
      const record = source.reference || source.id === officialId ? undefined :
        await ctx.credentials.describeRecord(credentialKey('llm-pi-ai', source.id))
      if (record?.configured ? record.kind === 'api-key' :
        ref && isCredentialRefName(ref) && (await ctx.credentials.describe(credentialRef(ref))).configured) {
        result.push({ ...common, account: source.id, label: names.get(source.id) ?? source.name })
      }
    }
    for (const profile of rows.filter(r => r.provider === source.id && r.binding === source.binding)) {
      if (!mediaAccountEnabled(ctx, profile.id)) continue
      const auth = await isolated(ctx.credentials, profile).read(profile.id)
      if (auth?.type === 'api_key' && typeof auth.key === 'string' && normalizeApiKey(auth.key).ok) {
        const studio = source.gateway?.owner === studioId ? studioOrigin(profile.workspaceId) : undefined
        result.push({ ...common, profile, account: profile.id, label: profile.label,
          ...(studio && { origin: studio, binding: hash([binding, studio]) }) })
      }
    }
  }
  return result
}

function find(targets: Account[], rule: Rule) {
  return targets.find(t => t.provider === rule.provider && t.account === rule.account)
}
function project(t: Account): Target {
  return { account: t.account, provider: t.provider, label: t.label, name: t.name, origin: t.origin, basePath: t.basePath }
}

export async function localInfo(ctx: Context, catalog: CatalogSource): Promise<LocalInfo> {
  const { manifest, revision } = snapshot(ctx)
  return { manifest, revision, targets: (await mediaAccounts(ctx, catalog)).map(project) }
}

export async function localRoutes(ctx: Context, catalog: CatalogSource, index?: MediaIndex): Promise<Resolved[]> {
  const { manifest, bindings } = snapshot(ctx)
  if (!manifest.routes.length) return []
  const targets = await mediaAccounts(ctx, catalog, undefined, index)
  const signed = catalog.info().providers.find(p => p.id === 'open-design')?.installed?.entries.flatMap(e => e.models)
  const models = new Map(signed?.map(model => [model.id, model]))
  return manifest.routes.filter(rule => {
    if (!designServices.some(id => rule.provider === id)) return true
    const kind = rule.action === 'audio_read' ? 'audio' : rule.action === 'video_read' ? 'video' : undefined
    return !kind || !inputEvidence(models.get(rule.model), kind)?.failed
  }).map(rule => {
    const pinned = bindings[rule.id]!
    const current = find(targets, rule)
    return { rule, key: pinned.key, account: current?.binding === pinned.binding ? current : undefined }
  })
}

export async function applyManifest(ctx: Context, catalog: CatalogSource, value: unknown, revision: unknown,
  confirmation?: unknown, check?: () => void, scope?: ReadonlySet<string>): Promise<Delta> {
  const manifest = parseManifest(value)
  const current = snapshot(ctx)
  if (revision !== current.revision) throw new Error('Settings changed. Reload the local media manifest.')
  const targets = await mediaAccounts(ctx, catalog)
  const before = new Map(current.manifest.routes.map(r => [r.id, r]))
  const bindings: Stored['bindings'] = Object.create(null)
  const insert: string[] = [], replace: string[] = []
  const disable: string[] = []
  for (const rule of manifest.routes) {
    const prior = before.get(rule.id)
    before.delete(rule.id)
    const old = current.bindings[rule.id]
    const target = find(targets, rule)
    const changed = !prior || hash(prior) !== hash(rule)
    if (prior && old && !changed && (!target || target.binding === old.binding || (scope && !scope.has(rule.id)))) {
      bindings[rule.id] = old
      continue
    }
    if (!target) throw new Error('Choose a configured API-key account for route ' + rule.id + '.')
    if (prior && old) disable.push(old.key)
    if (prior) replace.push(rule.id)
    else insert.push(rule.id)
    bindings[rule.id] = { binding: target.binding, key: 'local-media/' + randomUUID() }
  }
  const remove = [...before.keys()]
  for (const id of remove) disable.push(current.bindings[id]!.key)
  const digest = hash([revision, manifest, manifest.routes.map(r => bindings[r.id]!.binding), insert, replace, remove])
  if (check) {
    if (confirmation !== digest) throw new Error('Preview the exact media manifest before saving.')
    check()
    if (insert.length + replace.length + remove.length) {
      await ctx.settings.mutate(current.ns, [
        manifest.routes.length
          ? { op: 'set', path: ['mediaManifest'], value: JSON.stringify({ manifest, bindings }) }
          : { op: 'unset', path: ['mediaManifest'] },
        ...disable.filter(key => Object.hasOwn(current.entries, key))
          .map(key => ({ op: 'unset' as const, path: ['mediaEntries', key] })),
        ...disable.filter(key => Object.hasOwn(current.preferences, key))
          .map(key => ({ op: 'unset' as const, path: ['mediaModels', key] })),
        ...disable.filter(key => Object.hasOwn(current.excluded, key))
          .map(key => ({ op: 'unset' as const, path: ['mediaExcluded', key] })),
        ...Object.entries(current.defaults).filter(([, key]) => typeof key === 'string' && disable.includes(key))
          .map(([action]) => ({ op: 'unset' as const, path: ['mediaPreferences', action] })),
      ], current.revision)
    }
  }
  return { insert, replace, remove, digest }
}

export async function apiKey(ctx: Context, account: Account) {
  if (!mediaAccountEnabled(ctx, account.account)) throw new Error('The selected media account is unavailable.')
  const { source, profile } = account
  try {
    let value: string | undefined
    if (profile) {
      const auth = await isolated(ctx.credentials, profile).read(profile.id)
      if (auth?.type === 'api_key') value = auth.key
    } else {
      const record = source.reference || source.id === officialId ? undefined :
        await ctx.credentials.readRecord(credentialKey('llm-pi-ai', source.id))
      const ref = source.reference ?? source.environment
      if (record?.kind === 'api-key') value = record.key
      else if (!record && ref && isCredentialRefName(ref)) value = (await ctx.credentials.resolve(credentialRef(ref)))?.value
    }
    const key = value && normalizeApiKey(value)
    if (key && key.ok) return key.value
  } catch { /* Never include credential backend diagnostics in tool output. */ }
  throw new Error('The selected media account is unavailable.')
}
