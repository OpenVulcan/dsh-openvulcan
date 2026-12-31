import { WebError, type WebSearchProvider } from '@deepseek-ai/dsh-web'
import { boundedJSON, object } from './http.ts'

interface SearchAuthorization { origin: string; key: string }

export function miniMaxSearch(id: string, title: string, authorize: () => Promise<SearchAuthorization>,
  enabled: () => boolean, request: typeof fetch = fetch, capture?: (raw: unknown)=>void): WebSearchProvider {
  return {
    id, title, available: enabled,
    async ready() { if (!enabled()) return false; try { await authorize(); return enabled() } catch { return false } },
    async search(input, signal = new AbortController().signal) {
      signal.throwIfAborted()
      if (!enabled()) throw new WebError('MiniMax search is disabled.', 'WEB_PROVIDER_UNAVAILABLE')
      if (!input.query.trim() || input.query.length > 8192 || (input.maxResults !== undefined &&
          (!Number.isSafeInteger(input.maxResults) || input.maxResults < 1))) {
        throw new WebError('Invalid MiniMax search request.', 'WEB_INVALID_REQUEST')
      }
      const auth = await authorize().catch(() => { throw new WebError('MiniMax search requires an account.', 'WEB_AUTH_REQUIRED') })
      if (!['https://api.minimax.io', 'https://api.minimaxi.com'].includes(auth.origin)) {
        throw new WebError('Unrecognized MiniMax destination.', 'WEB_PROVIDER_UNAVAILABLE')
      }
      signal.throwIfAborted()
      if (!enabled()) throw new WebError('MiniMax search is disabled.', 'WEB_PROVIDER_UNAVAILABLE')
      try {
        const response = await request(auth.origin + '/v1/coding_plan/search', {
          method: 'POST', headers: { Authorization: 'Bearer ' + auth.key, 'Content-Type': 'application/json' },
          body: JSON.stringify({ q: input.query }), redirect: 'error',
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        })
        if (!response.ok) { await response.body?.cancel(); throw new Error('Search request rejected.') }
        const data = await boundedJSON(response)
        if (!object(data) || !object(data.base_resp) || data.base_resp.status_code !== 0 || !Array.isArray(data.organic)) {
          throw new Error('Invalid MiniMax search response.')
        }
        capture?.(data)
        const sources = data.organic.map(item => {
          if (!object(item) || typeof item.link !== 'string') throw new Error('Invalid search source.')
          const url = URL.parse(item.link)
          if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid search URL.')
          return { url: item.link, ...(typeof item.title === 'string' ? { title: item.title } : {}),
            ...(typeof item.snippet === 'string' ? { snippet: item.snippet } : {}) }
        })
        const limit = Math.min(input.maxResults ?? 10, 10)
        return { sources: sources.slice(0, limit), truncated: sources.length > limit }
      } catch (error) {
        signal.throwIfAborted()
        throw new WebError('MiniMax search did not complete.', 'WEB_SEARCH_FAILED')
      }
    },
  }
}
