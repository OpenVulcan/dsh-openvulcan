import type { Operation } from './manifest.ts'

export type MediaDefaults = Readonly<Partial<Record<Operation, string>>>

// Only a saved inclusion or a manually chosen AI default grants access. Native service
// selections (search, dictation, read-aloud) never grant permission to a separate AI tool.
// 只有明确勾选或设为 AI 默认项才授权。宿主搜索、听写和朗读的选择不授权给独立 AI 工具。
export function aiSelected(key: string, action: Operation, excluded?: Readonly<Record<string, boolean>>, defaults?: MediaDefaults) {
  const flag = excluded?.[key]
  return flag === false || (flag === undefined && defaults?.[action] === key)
}

export function needsAiSelection(provider: string, action: Operation, local?: unknown) {
  return !!local || (action !== 'search' && action !== 'fetch' && !(provider === 'openai' && action === 'transcribe'))
}

// Native services store an optional account suffix. An AI preference identifies the model only.
// 宿主服务选择可能带账号后缀。AI 默认项只指定模型，不替用户切换账号。
export function nativeMediaKey(id: unknown) {
  if (typeof id !== 'string') return
  const [prefix, provider, action, model] = id.split('/')
  if (prefix !== 'openvulcan' || !provider || !action || !model) return
  return provider + '/media/' + action + '/' + model
}

export function nativeMediaDefaults(namespaces: readonly { ns: string; value: unknown }[], reader?: string): MediaDefaults {
  const value = (id: string) => namespaces.find(n => n.ns === id)?.value as Record<string, unknown> | undefined
  const web = value('web')
  return {
    search: nativeMediaKey(web?.searchProvider),
    fetch: nativeMediaKey(web?.fetchProvider),
    speech: nativeMediaKey(reader),
    transcribe: nativeMediaKey(value('speech-to-text')?.defaultProvider),
  }
}
