import type { ModelApi, ModelSpec } from '../model-catalog/runtime.ts'

export type Addition = {
  id: string
  name: string
  api: ModelApi
  contextWindow: number
  maxTokens?: number
  image: boolean
}

export function validAddition(item: Addition, apis: readonly ModelApi[]) {
  return apis.includes(item.api) && typeof item.id === 'string' && item.id.length <= 128
    && /^[a-zA-Z0-9][a-zA-Z0-9._:-]*(?:\/[a-zA-Z0-9][a-zA-Z0-9._:-]*)*$/.test(item.id)
    && typeof item.name === 'string' && !!item.name.trim() && item.name.length <= 100 && !/[\u0000-\u001f]/.test(item.name)
    && typeof item.image === 'boolean'
    && Number.isSafeInteger(item.contextWindow) && item.contextWindow > 0
    && (item.maxTokens === undefined || (Number.isSafeInteger(item.maxTokens) && item.maxTokens > 0
      && item.maxTokens < item.contextWindow))
}

// Custom entries supply model capabilities only. The service owns the endpoint,
// credentials and allowed APIs. Newly published IDs supersede a local addition.
// 自填模型只能声明能力，地址、凭据和协议范围由入口决定。同名模型进入维护清单后只使用维护版本。
export function mergeAdditions(models: ModelSpec[], apis: readonly ModelApi[], additions: readonly Addition[]) {
  if (!additions.length) return models
  const known = new Set(models.map(m => m.id))
  const result = [...models]
  for (const item of additions) {
    if (known.has(item.id) || !validAddition(item, apis)) continue
    known.add(item.id)
    result.push({ id: item.id, name: item.name, api: item.api, contextWindow: item.contextWindow,
      maxContextWindow: item.contextWindow, maxOutputTokens: item.maxTokens,
      input: item.image ? ['text', 'image'] : ['text'], reasoningEfforts: [] })
  }
  return result
}
