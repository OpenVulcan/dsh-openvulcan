import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { WebRuntime } from '@deepseek-ai/dsh-web'
import { sources } from '../packages/accounts/native.ts'
import { add, remove, rename } from '../packages/accounts/store.ts'
import { installNativeExtensions, nativeExtensionId } from '../packages/extensions/index.ts'
import { mediaProviders } from '../packages/media/catalog.ts'
import { seedCatalog } from './seed-catalog.ts'

const page = 'https://example.com/test'
const search = 'tavily/media/search/search'
const extract = 'tavily/media/fetch/extract'

async function fixture(t: TestContext) {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  const catalog = seedCatalog()
  const records = new Map<string, CredentialRecord>()
  ctx.provide('settings', { describe: () => [] })
  ctx.provide('llm', { listConfigurableProviders: () => [] })
  ctx.provide('credentials', {
    listRecords: async () => [...records.keys()].map(key => ({ key })),
    readRecord: async (key: string) => records.get(key),
    modifyRecord: async (key: string, fn: (current?: CredentialRecord) => Promise<CredentialRecord>) => {
      const record = await fn(records.get(key))
      records.set(key, record)
      return record
    },
    deleteRecord: async (key: string) => { records.delete(key) },
  })
  const models = async (all = false) => (await mediaProviders(ctx, catalog, all)).find(p => p.id === 'tavily')?.models
  assert.equal(await models(), undefined)
  const support = await models(true)
  assert(support?.some(m => m.key === search && m.unavailable))
  assert(support?.some(m => m.key === extract && m.unavailable))
  const source = sources(ctx, catalog).find(s => s.id === 'tavily')!
  const account = (name: string) => add(ctx.credentials, source.id, source.binding, name,
    { type: 'api_key', key: 'tvly-fixture-' + name })
  const one = await account('first')
  const two = await account('second')
  assert((await models())?.every(m => !m.unavailable))
  const flags: Record<string, boolean> = {}
  await ctx.plugin(WebRuntime, { searchProvider: nativeExtensionId('tavily', 'search', 'search', one.id),
    fetchProvider: nativeExtensionId('tavily', 'fetch', 'extract', two.id) })
  const refresh = installNativeExtensions(ctx, catalog, () => flags)
  await refresh()
  return { ctx, flags, refresh, one, two }
}

test('DSH web dispatches search and fetch to separately selected live Tavily accounts', async t => {
  const { ctx, flags, refresh, one, two } = await fixture(t)
  const requests: Request[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    requests.push(new Request(url, options))
    return Response.json(url.endsWith('/search')
      ? { results: [{ title: 'Test', url: page, content: 'Excerpt' }, { title: 'Second', url: page, content: 'More' }] }
      : { results: [{ url: page, raw_content: '## Heading' }], failed_results: [] })
  })
  const options = () => ctx.web.listProviders()
  assert.equal(options().search.length, 0)
  flags[search] = true
  await refresh()
  assert.equal(options().search.length, 2)
  assert.equal(options().fetch.length, 0)
  assert.deepEqual(await ctx.web.search({ query: 'test', maxResults: 1 }),
    { sources: [{ title: 'Test', url: page, snippet: 'Excerpt' }], truncated: true })
  flags[extract] = true
  await refresh()
  assert.equal(options().fetch.length, 2)
  assert.deepEqual((await ctx.web.fetch({ url: page + '#section' })).body, { kind: 'text', content: '## Heading' })
  assert.deepEqual(requests.map(r => [r.method, r.url, r.redirect, r.headers.get('Authorization')]), [
    ['POST', 'https://api.tavily.com/search', 'error', 'Bearer tvly-fixture-first'],
    ['POST', 'https://api.tavily.com/extract', 'error', 'Bearer tvly-fixture-second'],
  ])
  assert.equal((await requests[0]!.json()).max_results, 1)
  assert.deepEqual((await requests[1]!.json()).urls, [page])
  await rename(ctx.credentials, one, 'Renamed')
  await refresh()
  assert(options().search.some(p => p.title?.includes('Renamed')))
  assert(!JSON.stringify(options()).includes('tvly-fixture'))
  flags[search] = false
  await assert.rejects(ctx.web.search({ query: 'test' }))
  await remove(ctx.credentials, two.id)
  await assert.rejects(ctx.web.fetch({ url: page }))
  await refresh()
  assert.equal(options().search.length, 0)
  assert.equal(options().fetch.length, 1)
  await assert.rejects(ctx.web.fetch({ url: page }))
  assert.equal(requests.length, 2)
})

test('Tavily blocks invalid requests and never returns failed extracts or echoed secrets', async t => {
  const { ctx, flags, refresh } = await fixture(t)
  flags[search] = flags[extract] = true
  await refresh()
  const mock = t.mock.method(globalThis, 'fetch', async () => Response.json({
    results: [{ title: 'Test', url: page, content: 'tvly-fixture-first', raw_content: 'invalid' }],
    failed_results: [{ url: page, error: 'tvly-fixture-second' }],
  }))
  for (const url of ['https://localhost/', 'https://user@example.com/', 'http://127.0.0.1', 'file:///test']) {
    await assert.rejects(ctx.web.fetch({ url }), { code: 'WEB_INVALID_REQUEST' })
  }
  await assert.rejects(ctx.web.search({ query: 'test' }, AbortSignal.abort()))
  assert.equal(mock.mock.callCount(), 0)
  const safe = (error: unknown) => error instanceof Error && !error.message.includes('tvly-fixture')
  await assert.rejects(ctx.web.search({ query: 'q' }), safe)
  await assert.rejects(ctx.web.fetch({ url: page }), safe)
  assert.equal(mock.mock.callCount(), 2)
})
