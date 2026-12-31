import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { mergeAdditions, validAddition, type Addition } from '../packages/accounts/additions.ts'
import { section } from '../packages/core/catalog.ts'
import { addedModels, saveAdditions } from '../packages/harness/additions.ts'
import type { Remote } from '../packages/harness/settings.ts'
import type { ModelApi, ModelSpec } from '../packages/model-catalog/runtime.ts'

const service = 'qwen-token-plan-cn'
const apis: ModelApi[] = ['openai-completions']
const local: Addition = { id: 'demo/new', name: 'Local', api: 'openai-completions', contextWindow: 8192,
  maxTokens: 4096, image: true }
const published: ModelSpec = { id: 'published', name: 'Published', contextWindow: 4096, maxContextWindow: 8192,
  api: 'openai-completions', reasoningEfforts: ['low', 'high'], input: ['text', 'image'] }

test('a local model extends one service without copying or altering its signed capabilities', () => {
  const items = [published]
  const selected = mergeAdditions(items, apis, [local])
  assert.deepEqual(items, [published])
  assert.equal(selected.length, 2)
  const model = selected.find(m => m.id === local.id)!
  assert.equal(model.maxOutputTokens, local.maxTokens)
  assert.equal(model.contextWindow, local.contextWindow)
  assert.deepEqual(model.input, ['text', 'image'])
  assert.equal(model.api, local.api)
  assert.deepEqual(mergeAdditions(items, apis, []), [published])
})

test('a published ID takes precedence and duplicate local IDs cannot produce duplicate routes', () => {
  assert.equal(mergeAdditions([], apis, [local, local]).length, 1)
  const promoted = { ...published, id: local.id }
  assert.deepEqual(mergeAdditions([promoted], apis, [local]), [promoted])
})

test('only the entry’s allowed protocols can be used, and custom fields do not change the credential destination', () => {
  const wrong: Addition = { ...local, api: 'anthropic-messages' }
  assert(!validAddition(wrong, apis))
  assert.deepEqual(mergeAdditions([], apis, [wrong]), [])
  const untrusted = { ...local, baseURL: 'https://other.invalid', headers: { example: 'test' }, image: false }
  const model = mergeAdditions([], apis, [untrusted]).find(m => m.id === local.id)!
  assert.deepEqual(model.input, ['text'])
  assert(!('baseURL' in model || 'headers' in model))
})

test('malformed custom IDs and output reservations cannot invalidate a working service', () => {
  for (const fields of [{ id: '' }, { id: 'a/../b' }, { id: 'a?key=b' }, { id: 'a b' }, { name: ' ' },
    { contextWindow: 0 }, { contextWindow: 2.5 }, { maxTokens: local.contextWindow }, { maxTokens: -1 }]) {
    assert.deepEqual(mergeAdditions([published], apis, [{ ...local, ...fields }]), [published])
  }
})

function session(stale = false) {
  const view: SettingsNamespaceView = {
    ns: section, revision: 42, applies: 'live', autoGenerate: false, schema: {}, secrets: [],
    value: { additionalModels: { other: [local] } },
  }
  const writes: { ns: string; ops: SettingsPathOpView[]; revision: number }[] = []
  const remote: Remote = {
    $on: () => () => {},
    settings: {
      describe: async () => { throw new Error('Unexpected settings read.') },
      mutate: async (ns, ops, revision) => {
        writes.push({ ns, ops, revision })
        if (stale) return { ok: false, error: { code: 'conflict', message: 'Stale revision.' } }
        return { ok: true, value: view }
      },
    },
  }
  return { remote, writes, view }
}

test('adding and removing models only writes the selected entry under the control namespace', async () => {
  const { remote, view, writes } = session()
  assert.deepEqual(addedModels(view, 'other'), [local])
  assert.deepEqual(addedModels(view, service), [])
  await saveAdditions(remote, view, service, [local])
  await saveAdditions(remote, { ...view, revision: 43 }, service, [])
  assert.deepEqual(writes, [[local], []].map((value, i) => ({
    ns: section, revision: 42 + i, ops: [{ op: 'set', path: ['additionalModels', service], value }],
  })))
})

test('new Anthropic models store a mode with their mapping, other protocols never receive it', async () => {
  const { remote, view, writes } = session()
  const model: Addition = { ...local, api: 'anthropic-messages' }
  const settings = { id: model.id, value: { high: 'high' }, forceAdaptiveThinking: false }
  await saveAdditions(remote, view, 'gateway', [model], settings)
  const path = ['serviceLimits', 'gateway/' + model.id]
  assert.deepEqual(writes.flatMap(w => w.ops), [
    { op: 'set', path: ['additionalModels', 'gateway'], value: [model] },
    { op: 'set', path: [...path, 'reasoningEfforts'], value: settings.value },
    { op: 'set', path: [...path, 'forceAdaptiveThinking'], value: false },
  ])
  assert.equal(writes.length, 1)
  await saveAdditions(remote, view, service, [local], settings)
  assert(!writes.at(-1)!.ops.some(op => op.path.includes('forceAdaptiveThinking')))
})

test('a stale edit is not replayed and a native profile is never a write target', async () => {
  const { remote, view, writes } = session(true)
  await assert.rejects(saveAdditions(remote, { ...view, ns: 'llm-pi-ai' }, service, [local]))
  assert.equal(writes.length, 0)
  await assert.rejects(saveAdditions(remote, view, service, [local]))
  assert.equal(writes.length, 1)
})

test('reasoning can be saved with the addition in one revision without changing the native profile', async () => {
  const { remote, view, writes } = session()
  const mapping = { low: 'low', high: 'high' }
  await saveAdditions(remote, view, service, [local], { id: local.id, value: mapping })
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0]?.ops.at(-1), {
    op: 'set', path: ['serviceLimits', service + '/' + local.id, 'reasoningEfforts'], value: mapping,
  })
})
