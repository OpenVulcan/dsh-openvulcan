import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { platformId } from '../packages/accounts/contracts.ts'
import { commitModel, modelEdits, nativeTarget, readDraft, serviceTarget, supportedLevels, validMapping } from '../packages/harness/model-options.ts'
import { piNamespace, type Fields, type Profile } from '../packages/harness/providers.ts'
import type { Remote } from '../packages/harness/settings.ts'

function source(provider: string, data: Fields, declared?: boolean): Profile {
  const pi = declared !== undefined
  const ns = pi ? piNamespace : provider
  const value = pi ? { providers: { [provider]: data } } : data
  return {
    route: { provider, displayName: provider, settingsNs: ns, settingsPath: pi ? ['providers', provider] : [], declared },
    namespace: { ns, revision: 9, schema: {}, applies: 'live', autoGenerate: false, secrets: [], value, user: value, base: {} },
    configured: true, removable: false, data,
  }
}

test('native overrides are per model and per adapter, including live DeepSeek Account discovery', () => {
  const provider = source(platformId, {})
  const target = nativeTarget(provider, 'flash')!
  const limits = { contextWindow: '192000', maxTokens: '4096' }
  assert.deepEqual(modelEdits(target, limits, {}, []).ops, [
    { op: 'set', path: ['modelOverrides', 'flash', 'contextWindow'], value: 192000 },
    { op: 'set', path: ['modelOverrides', 'flash', 'maxTokens'], value: 4096 },
  ])
  assert.equal(nativeTarget(source(platformId, { models: [{ id: 'flash' }] }), 'flash'), undefined)
  const models = [{ id: 'pro' }, { id: 'flash' }]
  const api = source('deepseek-official', { models })
  const explicit = nativeTarget(api, 'flash')!
  assert.deepEqual(explicit.path, ['models', String(models.findIndex(m => m.id === 'flash'))])
  assert(explicit.explicitCatalog)
  assert.equal(nativeTarget(api, 'missing'), undefined)
  assert.equal(nativeTarget({ ...provider, configured: false }, 'flash'), undefined)
})

test('deleting the last override drops the id but never removes a declared model', () => {
  const id = 'models'
  const target = nativeTarget(source('openai', { modelOverrides: { [id]: { contextWindow: 64000 } } }, false), id)!
  assert.deepEqual(modelEdits(target, readDraft(target), {}, []).ops, [])
  const blank = { ...readDraft(target), contextWindow: '' }
  assert.deepEqual(modelEdits(target, blank, {}, []).ops, [
    { op: 'unset', path: ['providers', 'openai', 'modelOverrides', id] },
  ])
  const custom = nativeTarget(source('other', { models: [{ id, contextWindow: 64000 }] }, true), id)!
  assert.deepEqual(modelEdits(custom, blank, {}, []).ops, [{ op: 'unset', path: [...custom.path, 'contextWindow'] }])
})

test('custom inputs and effort mapping preserve unrelated fields, a stale index is never retried', async () => {
  const profile = source('other', { models: [{ id: 'x/y', name: 'XY' }] }, true)
  const target = nativeTarget(profile, 'x/y')!
  const mapping = { off: null, high: 'medium' }
  const draft = { ...readDraft(target), input: ['text', 'image'], reasoningEfforts: mapping }
  const levels = ['off', 'high']
  const { ops } = modelEdits(target, draft, {}, levels)
  assert.deepEqual(ops, [
    { op: 'set', path: [...target.path, 'input'], value: draft.input },
    { op: 'set', path: [...target.path, 'reasoningEfforts'], value: mapping },
  ])
  assert.equal(modelEdits(target, { ...draft, input: ['audio'] }, {}, levels).error, 'invalidForm')
  assert.equal(modelEdits(target, { ...draft, reasoningEfforts: { high: null } }, {}, levels).error, 'invalidMapping')
  let calls = 0
  const remote = { settings: { async mutate(ns, edits, revision) {
    calls++
    assert.equal(ns, piNamespace)
    assert.equal(revision, profile.namespace.revision)
    assert.deepEqual(edits, ops)
    return { ok: false, error: { code: 'stale', message: 'stale' } }
  } } } as Remote
  await assert.rejects(commitModel(remote, target, ops!), /stale/)
  assert.equal(calls, 1)
})

test('Anthropic thinking is per model, reversible, and preserves sibling compatibility flags', () => {
  const compat = { supportsLongCacheRetention: true, forceAdaptiveThinking: true }
  const models: Fields[] = [{ id: 'other' }, { id: 'chosen', compat }]
  const profile = source('custom', { api: 'anthropic-messages', models }, true)
  const chosen = nativeTarget(profile, 'chosen')!
  const draft = readDraft(chosen)
  assert.equal(draft.forceAdaptiveThinking, true)
  assert.equal(readDraft(nativeTarget(profile, 'other')!).forceAdaptiveThinking, undefined)
  for (const forceAdaptiveThinking of [false, undefined]) {
    assert.deepEqual(modelEdits(chosen, { ...draft, forceAdaptiveThinking }, {}, []).ops, [
      { op: 'set', path: [...chosen.path, 'compat'], value: forceAdaptiveThinking === false
        ? { ...compat, forceAdaptiveThinking } : { supportsLongCacheRetention: true } },
    ])
  }
  assert.equal(compat.forceAdaptiveThinking, true)
  const mixed = source('mixed', { modelOverrides: { chosen: { compat: { forceAdaptiveThinking: false } } } }, false)
  const target = nativeTarget(mixed, 'chosen', ['chosen'])!
  assert.equal(readDraft(target).forceAdaptiveThinking, false)
  assert.deepEqual(modelEdits(target, { ...readDraft(target), forceAdaptiveThinking: undefined }, {}, []).ops,
    [{ op: 'unset', path: target.path }])
  assert.equal(nativeTarget(mixed, 'other', ['chosen'])!.api, undefined)
  assert.equal(nativeTarget(mixed, 'other', 'all')!.api, 'anthropic-messages')
  const chat = nativeTarget(source('mixed', { api: 'openai-completions' }, false), 'chosen', 'all')!
  assert.deepEqual(modelEdits(chat, { ...readDraft(chat), forceAdaptiveThinking: true }, {}, []).ops, [])
})

test('managed Anthropic overrides are shared at the service and model boundary', () => {
  const key = 'gateway/demo'
  const target = serviceTarget(source('gateway', {}).namespace, key, { contextWindow: 32768, api: 'anthropic-messages' })
  const draft = readDraft(target)
  for (const forceAdaptiveThinking of [true, false]) {
    assert.deepEqual(modelEdits(target, { ...draft, forceAdaptiveThinking }, {}, []).ops,
      [{ op: 'set', path: ['serviceLimits', key, 'forceAdaptiveThinking'], value: forceAdaptiveThinking }])
    assert.deepEqual(modelEdits({ ...target, current: { forceAdaptiveThinking } }, draft, {}, []).ops,
      [{ op: 'unset', path: target.path }])
  }
})

test('wire values distinguish inheritance, disabled reasoning, omitted off and protocol restrictions', () => {
  const levels = ['off', 'high']
  const valid: Array<Fields | false | undefined> = [false, undefined, { off: null, high: 'max' }, { high: 'medium' }]
  for (const value of valid) {
    assert(validMapping(value, levels, false))
  }
  const invalid: Fields[] = [{}, { off: null }, { high: ' ' }, { high: null }, { other: 'high' }]
  for (const value of invalid) {
    assert(!validMapping(value, levels, false))
  }
  assert.deepEqual(supportedLevels('google-generative-ai', levels), ['high'])
  assert(!validMapping({ high: 'medium' }, levels, true))
  assert(validMapping({ high: 'high' }, levels, true))
})

test('catalog ceilings, positive integer values and completion space are checked before saving', () => {
  const target = serviceTarget(source('gateway', {}).namespace, 'gateway/model', { contextWindow: 64000, maxTokens: 8192 })
  const draft = { contextWindow: '64000', maxTokens: '8192' }
  assert.equal(modelEdits(target, draft, {}, []).ops?.length, 2)
  for (const value of ['0', '1.5', '-2', '8192', '64001', 'unknown']) {
    assert.equal(modelEdits(target, { ...draft, contextWindow: value }, {}, []).error, 'invalidLimit')
  }
  assert.equal(modelEdits(target, { ...draft, maxTokens: '8193' }, {}, []).error, 'invalidLimit')
})

test('managed models can add, disable and reset effort mappings while retaining token settings', () => {
  const key = 'open-design/custom'
  const setting = { serviceLimits: { [key]: { contextWindow: 4096 } } }
  const target = serviceTarget(source('gateway', setting).namespace, key, { contextWindow: 64000, api: 'anthropic-messages' })
  const base = { contextWindow: '4096', maxTokens: '' }
  const levels = ['off', 'low', 'high']
  const path = ['serviceLimits', key, 'reasoningEfforts']
  for (const value of [false as const, { low: 'low', high: 'high' }]) {
    assert.deepEqual(modelEdits(target, { ...base, reasoningEfforts: value }, {}, levels).ops,
      [{ op: 'set', path, value }])
    assert.deepEqual(modelEdits({ ...target, current: { ...target.current, reasoningEfforts: value } }, base, {}, levels).ops,
      [{ op: 'unset', path }])
  }
  assert(modelEdits(target, { ...base, reasoningEfforts: { off: null } }, {}, levels).error)
})
