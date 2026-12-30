import type { SettingsDescribeValue, SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { automaticWindow, windowCeiling, windowOptions, type PlanWindow, type WindowPreferences } from '../provider-chatgpt/windows.ts'
import type { DirectoryRemote } from './directory.ts'
import type { Operation } from '../media/manifest.ts'
import { goAlternate, isEnabled, section, type Visibility } from '../core/catalog.ts'

type Result<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } }

export interface Remote {
  settings: {
    describe(): Promise<Result<SettingsDescribeValue>>
    mutate(ns: string, changes: SettingsPathOpView[], expectedRevision: number): Promise<Result<SettingsNamespaceView>>
  }
  $on(event: 'settings/document-updated', listener: (ns: string) => void): () => void
}

const defaultNs = 'agent-default-model'

export interface Snapshot {
  defaults?: Pick<SettingsNamespaceView, 'revision' | 'base' | 'user'>
  reasoningDefaults?: Readonly<Record<string, string>>
  providerOrder?: string[]
  selectorServices?: Visibility
  inheritedServices?: Visibility
  modelAccounts?: Visibility
  inheritedAccounts?: Visibility
  models: Visibility
  inherited: Visibility
  mediaPreferences?: Readonly<Record<string, string>>
  inheritedPreferences?: Readonly<Record<string, string>>
  mediaExcluded?: Visibility
  inheritedExcluded?: Visibility
  windows: WindowPreferences
  inheritedWindows: WindowPreferences
  revision: number
  writable: boolean
}

function preferences(value: SettingsNamespaceView['value']) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('OpenVulcan settings unavailable')
  }
  const { models, reasoningDefaults = {}, providerOrder = [], selectorServices = {}, modelAccounts = {}, contextWindows = {},
    mediaPreferences = {}, mediaExcluded = {} } = value
  if (!reasoningDefaults || typeof reasoningDefaults !== 'object' || Array.isArray(reasoningDefaults)
    || Object.values(reasoningDefaults).some(level => typeof level !== 'string' || !level)) {
    throw new Error('Invalid reasoning defaults.')
  }
  if (!Array.isArray(providerOrder) || !providerOrder.every((id): id is string => typeof id === 'string' && !!id)) {
    throw new Error('Invalid provider order.')
  }
  if (!selectorServices || typeof selectorServices !== 'object' || Array.isArray(selectorServices)
    || Object.values(selectorServices).some(flag => typeof flag !== 'boolean')) throw new Error('Invalid service visibility.')
  if (!mediaPreferences || typeof mediaPreferences !== 'object' || Array.isArray(mediaPreferences)
    || Object.values(mediaPreferences).some(key => typeof key !== 'string')) {
    throw new Error('Invalid media preferences.')
  }
  if (!mediaExcluded || typeof mediaExcluded !== 'object' || Array.isArray(mediaExcluded)
    || Object.values(mediaExcluded).some(flag => typeof flag !== 'boolean')) throw new Error('Invalid media selection.')
  if (!modelAccounts || typeof modelAccounts !== 'object' || Array.isArray(modelAccounts)
    || Object.values(modelAccounts).some(flag => typeof flag !== 'boolean')) {
    throw new Error('Invalid OpenVulcan account preferences.')
  }
  if (!models || typeof models !== 'object' || Array.isArray(models)
    || Object.values(models).some(flag => typeof flag !== 'boolean')) {
    throw new Error('Invalid OpenVulcan model preferences')
  }
  if (!contextWindows || typeof contextWindows !== 'object' || Array.isArray(contextWindows)
    || Object.values(contextWindows).some(n => typeof n !== 'number' || !Number.isSafeInteger(n) || n < automaticWindow)) {
    throw new Error('Invalid OpenVulcan context window preferences.')
  }
  return {
    reasoningDefaults: reasoningDefaults as Record<string, string>,
    mediaPreferences: mediaPreferences as Record<string, string>,
    mediaExcluded: mediaExcluded as Visibility,
    providerOrder, selectorServices: selectorServices as Visibility,
    modelAccounts: modelAccounts as Visibility, models: models as Visibility,
    windows: contextWindows as WindowPreferences,
  }
}

function snapshot(view: SettingsNamespaceView | undefined, writable: boolean): Snapshot {
  if (!view || view.ns !== section) throw new Error('OpenVulcan settings unavailable')
  const base = view.base === undefined ? undefined : preferences(view.base)
  return {
    ...preferences(view.value),
    inheritedServices: base?.selectorServices ?? {},
    inheritedAccounts: base?.modelAccounts ?? {},
    inherited: base?.models ?? {},
    inheritedPreferences: base?.mediaPreferences ?? {},
    inheritedExcluded: base?.mediaExcluded ?? {},
    inheritedWindows: base?.windows ?? {},
    revision: view.revision,
    writable,
  }
}

export async function readSettings(remote: Remote) {
  const result = await remote.settings.describe()
  if (!result.ok) throw new Error(result.error.message)
  return {
    ...snapshot(result.value.namespaces.find(entry => entry.ns === section), result.value.writable),
    namespaces: result.value.namespaces,
    defaults: result.value.namespaces.find(entry => entry.ns === defaultNs),
  }
}

type ModelField = 'selectorServices' | 'models' | 'modelAccounts'

// An explicit false is an inclusion. Absence must never grant new models access.
// false 表示已手动勾选，缺省时不向 AI 开放。默认项和勾选状态同步提交。
export async function selectMedia(remote: Remote, current: Snapshot, action: Operation, key: string,
  change: 'default' | 'include' | 'exclude') {
  if (!current.writable) throw new Error('Read-only profile')
  const changes: SettingsPathOpView[] = []
  const exclude = change === 'exclude'
  if (key && current.mediaExcluded?.[key] !== exclude) {
    const path = ['mediaExcluded', key]
    changes.push(current.inheritedExcluded?.[key] === exclude
      ? { op: 'unset', path } : { op: 'set', path, value: exclude })
  }
  if (change === 'default' || (exclude && current.mediaPreferences?.[action] === key)) {
    const value = exclude ? '' : key
    const path = ['mediaPreferences', action]
    changes.push(value === (current.inheritedPreferences?.[action] ?? '')
      ? { op: 'unset', path } : { op: 'set', path, value })
  }
  if (!changes.length) return
  const result = await remote.settings.mutate(section, changes, current.revision)
  if (!result.ok) throw new Error(result.error.message)
}

export async function setProviderOrder(remote: Remote, current: Snapshot, order?: string[]) {
  if (!current.writable) throw new Error('Read-only profile')
  const result = await remote.settings.mutate(section, [
    order ? { op: 'set', path: ['providerOrder'], value: order } : { op: 'unset', path: ['providerOrder'] },
  ], current.revision)
  if (!result.ok) throw new Error(result.error.message)
}

export function setModel(remote: Remote, current: Snapshot, id: string, value: boolean, field: ModelField = 'models') {
  return setModels(remote, current, [id], value, field)
}

// Issue one revision-checked mutation, including removals of inherited overrides.
// 一次批量操作只提交一个版本，恢复继承值时一并移除覆盖项。
export async function setModels(remote: Remote, current: Snapshot, ids: readonly string[], value: boolean,
  field: ModelField = 'models') {
  if (!current.writable) throw new Error('Read-only profile')
  const [flags, inherited] = field === 'selectorServices' ? [current.selectorServices ?? {}, current.inheritedServices ?? {}]
    : field === 'modelAccounts' ? [current.modelAccounts ?? {}, current.inheritedAccounts ?? {}]
    : [current.models, current.inherited]
  const changes: SettingsPathOpView[] = []
  for (const id of new Set(ids)) {
    if (isEnabled(flags, id) === value) continue
    const path = [field, id]
    const alternate = field === 'models' && goAlternate(id)
    const fallback = inherited[id] ?? (alternate ? flags[alternate] : undefined) ?? true
    changes.push(value === fallback ? { op: 'unset', path } : { op: 'set', path, value })
  }
  if (!changes.length) return current
  const result = await remote.settings.mutate(section, changes, current.revision)
  if (!result.ok) throw new Error(result.error.message)
  return { ...snapshot(result.value, current.writable), defaults: current.defaults }
}

export async function setContextWindow(remote: Remote, current: Snapshot, key: string, bounds: PlanWindow, value: number) {
  if (!current.writable) throw new Error('Read-only profile')
  if (value !== automaticWindow && (!windowOptions(bounds).includes(value) || value > windowCeiling(bounds))) {
    throw new Error('Unsupported context window for this ChatGPT plan.')
  }
  const path = ['contextWindows', key]
  const change: SettingsPathOpView = value === (current.inheritedWindows[key] ?? automaticWindow)
    ? { op: 'unset', path }
    : { op: 'set', path, value }
  const result = await remote.settings.mutate(section, [change], current.revision)
  if (!result.ok) throw new Error(result.error.message)
}

export async function setDefault(remote: Pick<DirectoryRemote, 'settings' | 'models'>, current: Snapshot, provider: string,
  model: string, effort?: string) {
  if (!current.writable || !current.defaults) throw new Error('Default model is not editable.')
  // Validate the route again before writing. Account and adapter changes have separate revisions.
  // 账号与适配器有独立的更新周期，写设置前重新核对路由和思考等级。
  const catalog = await remote.models.catalog()
  if (!catalog.ok) throw new Error(catalog.error.message)
  const selected = catalog.value.groups.find(group => group.id === provider)?.models.find(item => item.id === model)
  if (!selected || (effort !== undefined && !selected.reasoning?.efforts.some(level => level.id === effort))) {
    throw new Error('The model or reasoning level is no longer available.')
  }
  const { user, base, revision } = current.defaults
  const changes: SettingsPathOpView[] = [
    { op: 'set', path: ['provider'], value: provider },
    { op: 'set', path: ['model'], value: model },
  ]
  if (effort !== undefined) {
    changes.push({ op: 'set', path: ['reasoningEffort'], value: effort })
  } else {
    if (base && typeof base === 'object' && 'reasoningEffort' in base && base.reasoningEffort != null) {
      throw new Error('Select a reasoning level to override the inherited one.')
    }
    if (user && typeof user === 'object' && 'reasoningEffort' in user) {
      changes.push({ op: 'unset', path: ['reasoningEffort'] })
    }
  }
  const result = await remote.settings.mutate(defaultNs, changes, revision)
  if (!result.ok) throw new Error(result.error.message)
  // DSH replaces its single default on every model switch. Persist only explicit
  // settings-page choices per account route, never a temporary session adjustment.
  // DSH 切换模型会覆盖全局默认项。按账号路由单独保留设置页选择，不记录临时调档。
  const key = provider + '/' + model
  if (current.reasoningDefaults?.[key] !== effort) {
    const path = ['reasoningDefaults', key]
    const saved = await remote.settings.mutate(section, [effort === undefined
      ? { op: 'unset', path } : { op: 'set', path, value: effort }], current.revision)
    if (!saved.ok) throw new Error(saved.error.message)
  }
}
