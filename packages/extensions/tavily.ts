import { meter } from '../media/meter.ts'
import { isIP } from 'node:net'
import type { Context } from '@deepseek-ai/cordis'
import { WebError, type WebFetchProvider, type WebSearchProvider } from '@deepseek-ai/dsh-web'
import type { Catalog } from '../model-catalog/runtime.ts'
import { apiKey, mediaAccounts, type MediaIndex } from '../media/local.ts'
import { publicIP } from '../media/minimax.ts'
import { boundedJSON, object } from './http.ts'

type WebCatalog = Pick<Catalog, 'info'>

// An unrelated custom provider with the same name must never supply credentials.
// 同名自定义服务不能替代官方 Tavily 账号。
export async function tavilyAccounts(ctx: Context, catalog: WebCatalog, index?: MediaIndex) {
  const rows = await mediaAccounts(ctx, catalog, 'tavily', index)
  return rows.filter(row => row.source.gateway?.owner === 'tavily' && row.profile)
}

function webLink(value: unknown) {
  const url = typeof value === 'string' && value.length <= 8192 ? URL.parse(value) : null
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (isIP(host) ? !publicIP(host) : !host.includes('.') || /\.(localhost|local|internal)$/.test(host)) return
  return url
}

export function tavilyProvider(id: string, title: string, ctx: Context, catalog: WebCatalog,
  account: string, enabled: () => boolean): WebSearchProvider & WebFetchProvider {
  async function current() {
    return (await tavilyAccounts(ctx, catalog)).find(row => row.account === account)
  }
  async function request(path: 'search' | 'extract', body: object, signal: AbortSignal) {
    signal.throwIfAborted()
    if (!enabled()) throw new WebError('Tavily is disabled.', 'WEB_PROVIDER_UNAVAILABLE')
    const target = await current().catch(() => undefined)
    const key = target && await apiKey(ctx, target).catch(() => undefined)
    if (!target || !key) throw new WebError('Tavily requires an API key.', 'WEB_AUTH_REQUIRED')
    signal.throwIfAborted()
    if (!enabled()) throw new WebError('Tavily is disabled.', 'WEB_PROVIDER_UNAVAILABLE')
    try {
      const response = await fetch(target.origin + '/' + path, {
        method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify(ctx.get?.('openvulcanMediaUsage') ? { ...body, include_usage:true } : body), redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
      })
      if (!response.ok) { await response.body?.cancel(); throw new Error('Request failed.') }
      const data = await boundedJSON(response)
      signal.throwIfAborted()
      if (!enabled() || !object(data) || !Array.isArray(data.results) || JSON.stringify(data).includes(key)) {
        throw new Error('Invalid Tavily response.')
      }
      if (path === 'extract' && data.failed_results !== undefined &&
        (!Array.isArray(data.failed_results) || data.failed_results.length)) throw new Error('Extraction failed.')
      meter(ctx,'tavily',account,path,path === 'extract' ? 'fetch' : 'search')(data)
      return data.results as unknown[]
    } catch {
      signal.throwIfAborted()
      throw new WebError('Tavily request failed.', path === 'search' ? 'WEB_SEARCH_FAILED' : 'WEB_FETCH_FAILED')
    }
  }
  return {
    id, title, available: enabled,
    async ready() { return enabled() && !!await current().catch(() => undefined) && enabled() },
    async search({ query, maxResults = 5 }, signal = new AbortController().signal) {
      if (!query.trim() || query.length > 8192 || !Number.isSafeInteger(maxResults) || maxResults < 1) {
        throw new WebError('Invalid Tavily search request.', 'WEB_INVALID_REQUEST')
      }
      const limit = Math.min(20, maxResults)
      const results = await request('search', { query, max_results: limit, search_depth: 'basic',
        include_answer: false, include_raw_content: false }, signal)
      const sources = results.slice(0, limit).map(item => {
        if (!object(item) || typeof item.url !== 'string' || !webLink(item.url) ||
          typeof item.content !== 'string' || typeof item.title !== 'string') {
          throw new WebError('Invalid Tavily source.', 'WEB_SEARCH_FAILED')
        }
        return { url: item.url, title: item.title, snippet: item.content }
      })
      return { sources, truncated: results.length > limit }
    },
    async fetch({ url }, signal = new AbortController().signal) {
      const page = webLink(url)
      if (!page) throw new WebError('Expected a public page URL.', 'WEB_INVALID_REQUEST')
      page.hash = ''
      const results = await request('extract', { urls: [page.href], extract_depth: 'basic', format: 'markdown' }, signal)
      const item = results[0]
      if (results.length !== 1 || !object(item) || typeof item.url !== 'string' || !webLink(item.url) ||
        typeof item.raw_content !== 'string' || !item.raw_content.trim()) {
        throw new WebError('Invalid Tavily page.', 'WEB_FETCH_FAILED')
      }
      // Extract reports success without the origin's HTTP status, like DeepSeek Fetch.
      // 与原生 DeepSeek Fetch 一致，200 表示提取成功，源站状态码未返回。
      return { url: item.url, statusCode: 200, body: { kind: 'text', content: item.raw_content }, truncated: false }
    },
  }
}
