import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { LlmAdapter, LlmRuntime } from '@deepseek-ai/dsh-llm'
import { goSupplementId } from '../packages/accounts/contracts.ts'
import type { ModelPolicy } from '../packages/core/catalog.ts'
import { publishModels } from '../packages/harness/publication.ts'

class Fixture extends LlmAdapter {
  wait?: Promise<void>
  override async listModels(provider: string) {
    await this.wait
    return ['a/b', 'other'].map(id => ({ provider, id, name: id }))
  }
  override stream(): never { throw new Error('Listing must never start inference.') }
}

test('DSH discovery and catalog membership follow the entry, account and per-route model switches', async t => {
  const runtime = new LlmRuntime(new Context())
  const alias = 'ov-account-extra'
  const service = 'opencode-go'
  const owned = new Set([alias, goSupplementId])
  const adapter = new Fixture()
  const registration = runtime.registerAdapter([service, ...owned, 'independent'], adapter)
  t.after(() => registration())
  const initial = runtime.listModels
  let policy: ModelPolicy = { models: { [alias + '/a/b']: false } }
  const publication = publishModels(runtime, () => policy, id => owned.has(id) ? service : id)
  t.after(() => publication.dispose())
  const ids = async (id: string) => (await runtime.listModels(id)).map(m => m.id)
  assert.deepEqual(await ids(alias), ['other'])
  assert.deepEqual(await ids(service), ['a/b', 'other'])
  assert.equal(await runtime.isModelInCatalog(alias, 'a/b'), false)
  assert.deepEqual((await publication.library(alias)).map(m => m.id), ['a/b', 'other'])
  policy = { models: {}, modelAccounts: { [service]: false } }
  assert.deepEqual(await ids(service), [])
  assert.deepEqual(await ids(goSupplementId), [])
  assert.equal(await runtime.isModelInCatalog(alias, 'a/b'), true)
  policy = { models: {}, selectorServices: { [service + '/a/b']: false } }
  for (const route of [service, ...owned]) assert.deepEqual(await ids(route), ['other'])
  policy = { models: { [alias + '/other']: true }, selectorServices: { [service]: false } }
  for (const route of [service, ...owned]) assert.deepEqual(await ids(route), [])
  assert.deepEqual(await ids('independent'), ['a/b', 'other'])
  policy = { models: { [goSupplementId + '/other']: false } }
  assert.deepEqual(await ids(service), ['a/b'])
  assert.deepEqual(await ids(alias), ['a/b', 'other'])
  policy = { models: { ...policy.models, [service + '/other']: true } }
  assert.deepEqual(await ids(service), ['a/b', 'other'])
  policy = { models: { [service + '/other']: false } }
  assert.deepEqual(await ids(goSupplementId), ['a/b'])
  owned.delete(goSupplementId)
  assert.deepEqual(await ids(goSupplementId), ['a/b', 'other'])
  publication.dispose()
  assert.equal(runtime.listModels, initial)
  assert.deepEqual(await ids(alias), ['a/b', 'other'])
})

test('a pending discovery observes the latest policy and removal preserves later integrations', async () => {
  const runtime = new LlmRuntime(new Context())
  const adapter = new Fixture()
  const registration = runtime.registerAdapter(['native'], adapter)
  let policy: ModelPolicy = { models: {} }
  const publication = publishModels(runtime, () => policy, id => id)
  let resume!: () => void
  adapter.wait = new Promise<void>(resolve => { resume = resolve })
  const listed = runtime.listModels('native')
  policy = { models: { 'native/a/b': false } }
  resume()
  assert.deepEqual((await listed).map(m => m.id), ['other'])
  const delegated = runtime.listModels.bind(runtime)
  const later = (id: string) => delegated(id)
  runtime.listModels = later
  publication.dispose()
  assert.equal(runtime.listModels, later)
  assert.equal(await runtime.isModelInCatalog('native', 'a/b'), true)
  registration()
})
