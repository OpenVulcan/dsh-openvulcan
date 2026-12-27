import type { LlmConfigurableProvider, LlmDiscoveredModel } from '@deepseek-ai/dsh-llm/types'
import type { PiAiModelOverride } from '@deepseek-ai/dsh-llm-pi-ai'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import type { Entry, ModelApi, ModelSpec } from '../model-catalog/runtime.ts'
import type { DirectoryRemote } from './directory.ts'

type Result<T> = { ok: true; value: T } | { ok: false; error: { message: string } }
export type NativeRemote = DirectoryRemote & {
  llm: {
    listConfigurableProviders(): Promise<Result<LlmConfigurableProvider[]>>
    discoverModels(ns: string, request: { provider: string }): Promise<Result<LlmDiscoveredModel[]>>
  }
}

export interface NativeCatalog {
  [provider: string]: {
    models: { id: string; api: string }[]
    api?: ModelApi
    baseURL?: string
  }
}

export function canSupplementNative(entry: Entry, model: ModelSpec, native?: NativeCatalog) {
  if (entry.binding.kind !== 'native') return false
  if (entry.protocol === 'openai-responses.v1') return true
  const defaults = native?.[entry.binding.providerId]
  const known = defaults?.models.find(item => item.id === model.id)
  return !!model.api && (known ? known.api === model.api : defaults?.api === model.api && !!defaults.baseURL)
}

type Value = SettingsNamespaceView['value']
type Fields = Record<string, Value>

function object(value: Value | undefined): value is Fields {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function profileAt(value: Value | undefined, path: readonly string[]) {
  for (const key of path) {
    if (!object(value) || !Object.hasOwn(value, key)) return undefined
    value = value[key]
  }
  return object(value) ? value : undefined
}

function fields(model: ModelSpec) {
  return {
    name: model.name, contextWindow: model.contextWindow, input: model.input,
    // A shared input/output ceiling is capacity, not a per-request output reservation.
    // 输入输出共享窗口属于能力上限，不能把整个窗口变成每次请求的输出预留。
    ...(model.maxOutputTokens === undefined || model.maxOutputTokens >= model.contextWindow
      ? {} : { maxTokens: model.maxOutputTokens }),
    reasoningEfforts: model.reasoningEfforts.length
      ? Object.fromEntries(model.reasoningEfforts.map(level => [level === 'none' ? 'off' : level, level])) : false,
  } satisfies PiAiModelOverride
}

function supplement(path: string[], current: Fields, user: Fields | undefined, model: ModelSpec): SettingsPathOpView[] {
  const ops: SettingsPathOpView[] = []
  for (const [key, value] of Object.entries(fields(model))) {
    // Schemastery materializes omitted input as []; DSH treats that as inherited.
    // 省略 input 时 Schema 会生成空数组，DSH 将其视为继承。
    if (user && Object.hasOwn(user, key)) continue
    if (Object.hasOwn(current, key) && !(key === 'input' && Array.isArray(current.input) && !current.input.length)) continue
    ops.push({ op: 'set', path: [...path, key], value })
  }
  return ops
}

function modelIndex(models: readonly unknown[]) {
  const ids = new Map<string, number>()
  for (const [index, item] of models.entries()) {
    if (!item || typeof item !== 'object' || !('id' in item) || typeof item.id !== 'string' || !item.id) {
      throw new Error('Invalid native model list.')
    }
    if (ids.has(item.id)) throw new Error('Duplicate native model id.')
    ids.set(item.id, index)
  }
  return ids
}

async function edits(remote: NativeRemote, route: LlmConfigurableProvider, view: SettingsNamespaceView,
  entry: Entry, model: ModelSpec, nativeResponses: readonly string[], native: NativeCatalog): Promise<SettingsPathOpView[]> {
  const { settingsPath: path, provider } = route
  const parent = path.length ? profileAt(view.value, path.slice(0, -1)) : undefined
  const absent = parent && !Object.hasOwn(parent, provider)
  const profile = absent ? {} : profileAt(view.value, path)
  const legacy = entry.protocol === 'openai-responses.v1'
  const api = legacy ? 'openai-responses' : model.api
  if (!profile || !api || (profile.api === undefined
    ? legacy ? !nativeResponses.includes(provider) : !canSupplementNative(entry, model, native)
    : profile.api !== api)) {
    throw new Error('Cannot confirm the native model protocol.')
  }
  const known = native[provider]
  if (!legacy && (!canSupplementNative(entry, model, native) ||
    (profile.baseURL !== undefined && profile.baseURL !== known?.baseURL))) {
    throw new Error('The native model catalog does not match this endpoint.')
  }
  const { models = [], modelOverrides = {} } = profile
  if (!Array.isArray(models) || !object(modelOverrides) || (models.length && Object.keys(modelOverrides).length)) {
    throw new Error('Invalid native model configuration.')
  }
  const next = { id: model.id, ...fields(model) }
  if (models.length) {
    const index = modelIndex(models).get(model.id)
    if (index === undefined) return [{ op: 'set', path: [...path, 'models', String(models.length)], value: next }]
    const target = [...path, 'models', String(index)]
    const user = profileAt(view.user, path)?.models
    const raw = Array.isArray(user) ? user[index] : undefined
    const existing = models[index]
    if (!object(existing)) throw new Error('Invalid native model entry.')
    return supplement(target, existing, object(raw) ? raw : undefined, model)
  }

  // Only the adapter owns discovery. Passing no URL or credentials restricts pi-ai to its installed catalog.
  // 发现接口属于适配器。不传地址和凭据，pi-ai 只能读取已安装的目录。
  const adapter = path.length ? route.settingsNs : 'llm-pi-ai'
  const installed = await remote.llm.discoverModels(adapter, { provider })
  if (!installed.ok) throw new Error(installed.error.message)
  const defaults = modelIndex(installed.value)
  if (!defaults.size || Object.keys(modelOverrides).some(id => !defaults.has(id))) {
    throw new Error('The installed catalog does not match this provider.')
  }
  if (!legacy && ([...defaults.keys()].some(id => !known?.models.some(item => item.id === id)) ||
    (known?.models.some(item => item.id === model.id) && !defaults.has(model.id)))) {
    throw new Error('The native model catalog changed before supplementation.')
  }
  if (defaults.has(model.id)) {
    const target = [...path, 'modelOverrides', model.id]
    const current = Object.hasOwn(modelOverrides, model.id) ? modelOverrides[model.id] : {}
    if (!object(current)) throw new Error('Invalid native model override.')
    return supplement(target, current, profileAt(view.user, target), model)
  }

  // A non-empty list replaces every installed model and cannot coexist with overrides.
  // 非空列表替换整个内置目录，且不能与覆盖项并存。
  if (Object.keys(modelOverrides).length) throw new Error('Adding this model would displace existing native overrides.')
  const retained = Array.from(defaults.keys(), id => ({ id }))
  return [{ op: 'set', path: [...path, 'models'], value: [...retained, next] }]
}

export async function addNative(remote: NativeRemote, entry: Entry, model: ModelSpec,
  nativeResponses: readonly string[] = [], native: NativeCatalog = {}): Promise<void> {
  const spec = entry.models.find(item => item.id === model.id)
  if (entry.binding.kind !== 'native' || !['openai-responses.v1', 'pi-ai.v1'].includes(entry.protocol) || !spec) {
    throw new Error('Invalid native catalog selection.')
  }
  const directory = await remote.llm.listConfigurableProviders()
  if (!directory.ok) throw new Error(directory.error.message)
  const matches = directory.value.filter(item => item.provider === entry.binding.providerId)
  const [route] = matches
  if (matches.length !== 1 || !route || route.declared !== false || route.error !== undefined || !route.settingsNs
    || !(route.settingsPath.length === 0 || (route.settingsPath.length === 2
      && route.settingsPath[0] === 'providers' && route.settingsPath[1] === route.provider))) {
    throw new Error('No unambiguous native provider profile.')
  }
  const settings = await remote.settings.describe()
  if (!settings.ok) throw new Error(settings.error.message)
  const namespaces = settings.value.namespaces.filter(item => item.ns === route.settingsNs)
  const [view] = namespaces
  if (!settings.value.writable || namespaces.length !== 1 || !view || !Number.isSafeInteger(view.revision) || view.revision < 0) {
    throw new Error('Native provider settings are not editable.')
  }
  const ops = await edits(remote, route, view, entry, spec, nativeResponses, native)
  if (!ops.length) return
  const result = await remote.settings.mutate(view.ns, ops, view.revision)
  if (!result.ok) throw new Error(result.error.message)
}
