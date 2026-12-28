import type { Operation } from './manifest.ts'

export type MediaDefaults = Readonly<Partial<Record<Operation, string>>>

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
