import type { Context } from '@deepseek-ai/cordis'
import type { Catalog, UtilityKind, UtilitySpec } from '../model-catalog/runtime.ts'
import { studioId } from '../accounts/studio.ts'
import { object } from '../provider-chatgpt/protocol.ts'
import { apiKey, mediaAccounts } from './local.ts'
import { boundedBody, jsonLimit } from './minimax.ts'
import { qwenBase } from './qwen.ts'

export type UtilityTarget = { provider: string; account: string; model: string }
export interface UtilityChoice extends UtilityTarget {
  kind: UtilityKind; label: string; name: string; service: string
}
type Question = { instructions?: string } & (
  { type: 'choice'; criteria: Record<string, string> } |
  { type: 'score'; criteria: string[] } |
  { type: 'noul'; criteria?: { true: string; false: string } }
)
type Source = Pick<Catalog, 'info' | 'provider'>
type Row = { index: number; relevance_score: number }
const text = (value: unknown) => typeof value === 'string' && !!value.trim()

async function targets(ctx: Context, catalog: Source, kind?: UtilityKind) {
  const doc = catalog.provider(studioId)
  if (doc?.provider !== studioId || !doc.utilities?.length) return []
  const specs = doc.utilities.filter(spec => !kind || kind === spec.kind)
  return (await mediaAccounts(ctx, catalog, studioId)).filter(qwenBase).flatMap(account =>
    specs.map(spec => ({ account, spec })))
}

// Only project stable IDs and labels to selectors. Resolve credentials again on every call.
// 选择器只接收稳定标识和名称。调用前按指定账号重查凭据，不回退到同名模型的其他账号。
export async function utilityChoices(ctx: Context, catalog: Source, kind?: UtilityKind): Promise<UtilityChoice[]> {
  return (await targets(ctx, catalog, kind)).map(({ account, spec }) => ({
    provider: account.provider, service: account.name, account: account.account, label: account.label,
    kind: spec.kind, model: spec.id, name: spec.name,
  }))
}

export function utilityService(ctx: Context, catalog: Source) {
  async function request(kind: UtilityKind, target: UtilityTarget | undefined, signal: AbortSignal,
    build: (spec: UtilitySpec) => { path: string; body: object }) {
    signal.throwIfAborted()
    const choice = target ?? ctx.openvulcanControl.utilityModels.get()[kind]
    if (!choice) throw new Error('Choose a model and account for ' + kind + '.')
    const row = (await targets(ctx, catalog, kind)).find(({ account, spec }) =>
      account.provider === choice.provider && account.account === choice.account && spec.id === choice.model)
    if (!row) throw new Error('Selected model or account unavailable for ' + kind + '.')
    const { path, body } = build(row.spec)
    const key = await apiKey(ctx, row.account)
    signal.throwIfAborted()
    const response = await fetch(row.account.origin + path, {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, model: row.spec.id }),
    })
    const raw = (await boundedBody(response, jsonLimit)).toString()
    let data: unknown
    try { data = JSON.parse(raw) } catch { throw new Error('Invalid Model Studio response.') }
    if (!object(data) || raw.includes(key)) throw new Error('Unexpected Model Studio response.')
    return data
  }

  return {
    list: (kind?: UtilityKind) => utilityChoices(ctx, catalog, kind),
    async embed(input: string[], signal: AbortSignal, target?: UtilityTarget): Promise<number[][]> {
      const count = input.length
      const data = await request('embedding', target, signal, spec => {
        if (!count || count > (spec.id === 'text-embedding-v4' ? 10 : 20) || !input.every(text)) {
          throw new Error('Invalid embedding batch.')
        }
        return { path: '/compatible-mode/v1/embeddings', body: { input, encoding_format: 'float' } }
      })
      const rows = data.data
      if (!Array.isArray(rows) || rows.length !== count) throw new Error('Invalid embedding count.')
      const vectors: number[][] = []
      let dimension: number | undefined
      for (const item of rows) {
        if (!item || !Number.isInteger(item.index) || item.index < 0 || item.index >= count || vectors[item.index] ||
          !Array.isArray(item.embedding) || !item.embedding.length || !item.embedding.every(Number.isFinite) ||
          (dimension !== undefined && dimension !== item.embedding.length)) throw new Error('Invalid embedding.')
        dimension = item.embedding.length
        vectors[item.index] = item.embedding
      }
      return vectors
    },
    async rerank(query: string, documents: string[], signal: AbortSignal, target?: UtilityTarget): Promise<Row[]> {
      if (!text(query) || !documents.length || documents.length > 500 || !documents.every(text)) {
        throw new Error('Invalid rerank input.')
      }
      const data = await request('rerank', target, signal, () => ({
        path: '/api/v1/services/rerank/text-rerank/text-rerank',
        body: { input: { query, documents }, parameters: { return_documents: false, top_n: documents.length } },
      }))
      const rows = object(data.output) && data.output.results
      const seen = new Set<number>()
      if (!Array.isArray(rows) || rows.length !== documents.length) throw new Error('Invalid rerank count.')
      return rows.map(item => {
        if (!item || !Number.isInteger(item.index) || item.index < 0 || item.index >= documents.length ||
          seen.has(item.index) || !Number.isFinite(item.relevance_score)) throw new Error('Invalid rerank result.')
        seen.add(item.index)
        return { index: item.index, relevance_score: item.relevance_score }
      })
    },
    async decide(state: string, questions: Record<string, Question>, signal: AbortSignal, target?: UtilityTarget) {
      const ids = Object.keys(questions)
      if (!text(state) || !ids.length || ids.length > 16) throw new Error('Invalid decision input.')
      const data = await request('decision', target, signal, () => ({
        path: '/compatible-mode/v1/systemone', body: { state, questions },
      }))
      const answers = data.answers
      if (!object(answers) || !ids.every(id => Object.hasOwn(answers, id))) throw new Error('Invalid decision result.')
      return answers
    },
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context { openvulcanUtilities: ReturnType<typeof utilityService> }
}
