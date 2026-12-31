import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { platformId, type AccountSource } from '../accounts/contracts.ts'
import { fields, type Fields, type Profile } from './providers.ts'
import type { ModelDetails } from './directory.ts'
import type { Remote } from './settings.ts'

export interface ModelTarget {
  ns: string
  revision: number
  path: string[]
  current: Fields
  api?: string
  pi?: boolean
  custom?: boolean
  explicitCatalog?: boolean
  limits?: { contextWindow: number; maxTokens?: number; api?: string }
}

// DeepSeek Account follows live discovery. A models list there is invalid. pi-ai
// also forbids combining an explicit list with per-id catalog overrides.
// DeepSeek 账号只能按 ID 覆盖。pi-ai 的显式列表和内置目录覆盖不能同时写入。
export function nativeTarget(profile: Profile, id: string, native?: AccountSource['anthropicModels']): ModelTarget | undefined {
  const { route, namespace, data } = profile
  const { provider, settingsPath } = route
  const pi = route.declared !== undefined
  if (route.error || !id || !profile.configured || namespace.ns !== route.settingsNs ||
    (!pi && provider !== platformId && provider !== 'deepseek-official') ||
    (settingsPath.length && (settingsPath.length !== 2 || settingsPath[0] !== 'providers' || settingsPath[1] !== provider))) return
  const { models = [], modelOverrides = {} } = data
  if (!Array.isArray(models) || !fields(modelOverrides) || (models.length && Object.keys(modelOverrides).length)) return
  const base = { ns: namespace.ns, revision: namespace.revision, pi, custom: route.declared === true,
    api: modelProtocol(typeof data.api === 'string' ? data.api : undefined, id, native) }
  if (models.length) {
    if (provider === platformId) return
    const index = models.findIndex(m => fields(m) && m.id === id)
    const current = models[index]
    if (!fields(current) || models.some((m, i) => i !== index && fields(m) && m.id === id)) return
    return { ...base, path: [...settingsPath, 'models', String(index)], current,
      explicitCatalog: provider === 'deepseek-official' }
  }
  if (provider !== platformId && route.declared !== false) return
  const current = Object.hasOwn(modelOverrides, id) ? modelOverrides[id] : {}
  if (!fields(current)) return
  return { ...base, path: [...settingsPath, 'modelOverrides', id], current }
}

export function serviceTarget(ns: SettingsNamespaceView, key: string, limits: ModelTarget['limits']): ModelTarget {
  const saved = fields(ns.value) && ns.value.serviceLimits
  const current = fields(saved) && saved[key]
  return { ns: ns.ns, revision: ns.revision, path: ['serviceLimits', key], current: fields(current) ? current : {},
    limits, pi: !!limits?.api, api: limits?.api }
}

export function supportedLevels(api: string | undefined, levels: string[]) {
  return api === 'google-generative-ai'
    ? levels.filter(l => ['minimal', 'low', 'medium', 'high', 'xhigh'].includes(l)) : levels
}

export function validMapping(value: Fields[string] | undefined, levels: string[], identity: boolean) {
  if (value === undefined || value === false) return true
  return fields(value) && Object.keys(value).some(level => level !== 'off') &&
    Object.entries(value).every(([level, wire]) => levels.includes(level) &&
      (identity ? level === wire : wire === null ? level === 'off' :
        typeof wire === 'string' && wire.trim().length > 0 && wire === wire.trim()))
}

export function modelProtocol(api: string | undefined, id: string, native?: AccountSource['anthropicModels']) {
  return api || (native === 'all' || native?.includes(id) ? 'anthropic-messages' : undefined)
}

export function adaptiveOverride(model: Fields) {
  return fields(model.compat) && typeof model.compat.forceAdaptiveThinking === 'boolean'
    ? model.compat.forceAdaptiveThinking : undefined
}

// An explicit false overrides an adaptive provider. Only removing the key restores inheritance.
// false 表示强制使用预算模式。只有移除该字段才恢复继承，其他兼容选项保持不变。
export function thinkingCompat(model: Fields, value: boolean | undefined) {
  const compat: Fields = fields(model.compat) ? { ...model.compat } : {}
  if (value === undefined) delete compat.forceAdaptiveThinking
  else compat.forceAdaptiveThinking = value
  return Object.keys(compat).length ? compat : undefined
}

export type Draft = {
  contextWindow: string
  maxTokens: string
  input?: string[]
  reasoningEfforts?: Fields | false
  forceAdaptiveThinking?: boolean
}
export function readDraft(target: ModelTarget): Draft {
  const { contextWindow, maxTokens, input, reasoningEfforts } = target.current
  const mode = target.limits ? target.current.forceAdaptiveThinking : adaptiveOverride(target.current)
  return { contextWindow: typeof contextWindow === 'number' ? String(contextWindow) : '',
    maxTokens: typeof maxTokens === 'number' ? String(maxTokens) : '',
    ...(target.api === 'anthropic-messages' && typeof mode === 'boolean' && { forceAdaptiveThinking: mode }),
    input: target.custom && Array.isArray(input) ? input.filter(v => typeof v === 'string') : [],
    reasoningEfforts: fields(reasoningEfforts) || reasoningEfforts === false ? reasoningEfforts : undefined }
}

export function modelEdits(target: ModelTarget, draft: Draft, details: ModelDetails, levels: string[]) {
  const original = readDraft(target)
  const ops: SettingsPathOpView[] = []
  const change = (key: string, value: Fields[string] | undefined) => {
    const path = [...target.path, key]
    ops.push(value === undefined ? { op: 'unset', path } : { op: 'set', path, value })
  }
  for (const key of ['contextWindow', 'maxTokens'] as const) {
    if (draft[key] === original[key]) continue
    const value = Number(draft[key])
    const ceiling = target.limits?.[key]
    if (draft[key] && (!Number.isSafeInteger(value) || value < 1 || (ceiling !== undefined && value > ceiling))) {
      return { error: 'invalidLimit' as const }
    }
    change(key, draft[key] ? value : undefined)
  }
  const context = Number(draft.contextWindow) || (original.contextWindow ? undefined : details.contextWindow)
  const output = Number(draft.maxTokens) || (original.maxTokens ? undefined : details.defaultMaxTokens)
  if (ops.length && context && output && output >= context) return { error: 'invalidLimit' as const }
  if (target.custom && JSON.stringify(draft.input) !== JSON.stringify(original.input)) {
    if (!draft.input?.every(value => value === 'text' || value === 'image')) return { error: 'invalidForm' as const }
    change('input', draft.input.length ? draft.input : undefined)
  }
  if (target.pi && JSON.stringify(draft.reasoningEfforts) !== JSON.stringify(original.reasoningEfforts)) {
    if (!validMapping(draft.reasoningEfforts, levels, target.api === 'google-generative-ai')) return { error: 'invalidMapping' as const }
    change('reasoningEfforts', draft.reasoningEfforts)
  }
  if (target.pi && target.api === 'anthropic-messages' && draft.forceAdaptiveThinking !== original.forceAdaptiveThinking) {
    if (target.limits) change('forceAdaptiveThinking', draft.forceAdaptiveThinking)
    else change('compat', thinkingCompat(target.current, draft.forceAdaptiveThinking))
  }
  // Removing the last override must leave no stale model ID after a catalog update.
  // 清空最后一个覆盖项时一并移除空节点，避免清单换代后残留失效 ID。
  if (ops.length && ops.every(op => op.op === 'unset') && target.path.at(-2) !== 'models' &&
    Object.keys(target.current).every(k => ops.some(op => op.path.at(-1) === k) ||
      (k === 'input' && Array.isArray(target.current.input) && !target.current.input.length))) {
    return { ops: [{ op: 'unset', path: target.path }] as SettingsPathOpView[] }
  }
  return { ops }
}

export async function commitModel(remote: Remote, target: ModelTarget, ops: SettingsPathOpView[]) {
  if (!ops.length) return
  const result = await remote.settings.mutate(target.ns, ops, target.revision)
  if (!result.ok) throw new Error(result.error.message)
}
