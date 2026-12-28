import type { LlmConfigurableProvider, LlmModelDiscoveryRequest, LlmDiscoveredModel } from '@deepseek-ai/dsh-llm/types'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import type { CredentialInfo } from '@deepseek-ai/dsh-credentials/types'
import type { DirectoryRemote } from './directory.ts'
import { accountPrefix, platformId, supplementOwners } from '../accounts/contracts.ts'
import { planId } from '../provider-chatgpt/contracts.ts'

type Result<T> = { ok: true; value: T } | { ok: false; error: { message: string } }
export type ModelRemote = DirectoryRemote & {
  web: { listProviders(): Promise<Result<import('@deepseek-ai/dsh-web/types').WebProviderList>> }
  $on(event: 'web/providers-changed', listener: () => void): () => void
  credentials: {
    describe(refs: string[]): Promise<Result<Record<string, CredentialInfo>>>
    set(ref: string, secret: string): Promise<Result<unknown>>
    unset(ref: string): Promise<Result<unknown>>
  }
  llm: {
    listConfigurableProviders(): Promise<Result<LlmConfigurableProvider[]>>
    discoverModels(ns: string, request: LlmModelDiscoveryRequest): Promise<Result<LlmDiscoveredModel[]>>
  }
}
interface Node {
  type?: string
  value?: unknown
  list?: Node[]
  sKey?: Node
  dict?: Record<string, Node>
}
export interface SettingsSchema {
  rehydrate(value: unknown): unknown
  nodeAtPath(root: unknown, path: readonly string[]): Node | undefined
}
export const piNamespace = 'llm-pi-ai'
export function profileOptions(schema: SettingsSchema, ns?: SettingsNamespaceView, path = ['providers', '\u0000probe']) {
  const root = ns && schema.rehydrate(ns.schema)
  const get = (...suffix: string[]) => ns && schema.nodeAtPath(root, [...path, ...suffix])
  const strings = (node?: Node) => node?.list?.map(v => v.value).filter(v => typeof v === 'string') ?? []
  const dict = get('models', '0', 'reasoningEfforts')?.list?.find(branch => branch.type === 'dict')
  const retries = get('retryPolicy')?.list?.map(n => n.dict?.mode?.value).filter(v => typeof v === 'string') ?? []
  return { protocols: strings(get('api')), levels: strings(dict?.sKey), retries }
}

type Value = SettingsNamespaceView['value']
export type Fields = Record<string, Value>
export function fields(value: Value | undefined): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function at(value: Value | undefined, path: readonly string[]) {
  for (const key of path) {
    if (!fields(value) || !Object.hasOwn(value, key)) return undefined
    value = value[key]
  }
  return value
}
export function keyRef(id: string) {
  return id.toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '_API_KEY'
}
export interface Profile {
  route: LlmConfigurableProvider
  namespace: SettingsNamespaceView
  data: Fields
  configured: boolean
  removable: boolean
  credential?: CredentialInfo
}
export function inLibrary(row: Profile) {
  if (row.route.provider === 'deepseek-official') {
    const user = row.namespace.user
    return row.credential?.configured || (fields(user) && Object.keys(user).length > 0)
  }
  return row.configured
}
export function profileFor(route: LlmConfigurableProvider, namespace: SettingsNamespaceView): Profile {
  const path = route.settingsPath
  const data = at(namespace.value, path)
  const user = at(namespace.user, path)
  const base = at(namespace.base, path)
  if (namespace.ns !== route.settingsNs || (data !== undefined && !fields(data))) {
    throw new Error('Invalid provider configuration.')
  }
  return { route, namespace, data: data ?? {}, configured: data !== undefined,
    removable: path.length > 0 && user !== undefined && base === undefined }
}

export async function readProfiles(remote: ModelRemote, namespaces: SettingsNamespaceView[]) {
  const result = await remote.llm.listConfigurableProviders()
  if (!result.ok) throw new Error(result.error.message)
  const rows = new Map<string, Profile>()
  for (const route of result.value) {
    const ns = namespaces.find(n => n.ns === route.settingsNs)
    if (!ns) continue
    if (rows.has(route.provider)) throw new Error('Ambiguous provider configuration.')
    rows.set(route.provider, profileFor(route, ns))
  }
  const refs = new Map<Profile, string[]>()
  for (const row of rows.values()) {
    const id = row.route.provider
    if (!row.configured || id === platformId) continue
    refs.set(row, typeof row.data.apiKeyEnv === 'string' ? [row.data.apiKeyEnv]
      : [keyRef(id), ...row.route.nativeAuth?.env ?? []])
  }
  const names = [...new Set([...refs.values()].flat())]
  const info = new Map<string, CredentialInfo>()
  // The credentials RPC accepts at most 64 references. Never request the values.
  // 凭据查询每批最多 64 个引用，只取状态。
  const batch = 64
  for (let i = 0; i < names.length; i += batch) {
    const answer = await remote.credentials.describe(names.slice(i, i + batch))
    if (answer.ok) for (const [ref, status] of Object.entries(answer.value)) info.set(ref, status)
  }
  for (const [row, keys] of refs) {
    row.credential = keys.map(ref => info.get(ref)).find(status => status?.configured) ?? info.get(keys[0]!)
  }
  return rows
}

export function customProfile(namespace: SettingsNamespaceView, id: string, taken: Set<string>) {
  if (namespace.ns !== piNamespace || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(id)
    || id.startsWith(accountPrefix) || supplementOwners.has(id) || id === planId || id === 'openvulcan-mock' || Object.hasOwn(Object.prototype, id)
    || [...taken].some(other => keyRef(other) === keyRef(id))) throw new Error('Invalid or duplicate provider ID.')
  const path = ['providers', id]
  if ([namespace.value, namespace.user, namespace.base].some(layer => at(layer, path) !== undefined)) {
    throw new Error('Provider already exists.')
  }
  return profileFor({ provider: id, displayName: id, declared: true,
    settingsNs: piNamespace, settingsPath: path }, namespace)
}

export function changes(row: Profile, patch: Fields, storeKey: boolean): SettingsPathOpView[] {
  const { route, data, namespace } = row
  const path = route.settingsPath
  if (namespace.ns !== route.settingsNs || route.provider === platformId ||
    (path.length && !(path.length === 2 && path[0] === 'providers' && path[1] === route.provider))) {
    throw new Error('Unsupported provider settings address.')
  }
  const next = { ...patch }
  if (storeKey && !data.apiKeyEnv) next.apiKeyEnv = keyRef(route.provider)
  if (!row.configured) return [{ op: 'set', path: [...path], value: next }]
  // Write edited fields only. In particular do not copy defaults or unrelated credentials.
  // 仅提交变动的字段，保留用户配置、继承值和无关凭据。
  return Object.entries(next).map(([key, value]) => value === '' || (key === 'models' && Array.isArray(value) && !value.length)
    ? { op: 'unset', path: [...path, key] }
    : { op: 'set', path: [...path, key], value })
}

export async function commitProfile(remote: ModelRemote, row: Profile, patch: Fields, key: string) {
  const { namespace, route, data } = row
  const ops = changes(row, patch, !!key)
  const ref = typeof data.apiKeyEnv === 'string' ? data.apiKeyEnv : keyRef(route.provider)
  if (ops.length) {
    const written = await remote.settings.mutate(namespace.ns, ops, namespace.revision)
    if (!written.ok) throw new Error(written.error.message)
  } else if (key) {
    const current = await remote.settings.describe()
    if (!current.ok || !current.value.writable ||
      current.value.namespaces.find(n => n.ns === namespace.ns)?.revision !== namespace.revision) {
      throw new Error('Provider configuration changed. Reopen the editor.')
    }
  }
  if (key) {
    // After committing a profile, a credential failure must never replay the mutation.
    // 配置先落盘，密钥失败时重新打开已保存的配置，不能重放创建操作。
    try { return (await remote.credentials.set(ref, key)).ok } catch { return false }
  }
  return true
}

export async function removeProfile(remote: ModelRemote, row: Profile) {
  if (!row.removable) throw new Error('Cannot remove inherited provider settings.')
  const result = await remote.settings.mutate(row.namespace.ns,
    [{ op: 'unset', path: [...row.route.settingsPath] }], row.namespace.revision)
  if (!result.ok) throw new Error(result.error.message)
}
