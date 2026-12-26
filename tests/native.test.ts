import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm/types'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { addNative, type NativeRemote } from '../packages/harness/native.ts'
import type { Entry, ModelSpec } from '../packages/model-catalog/runtime.ts'

const model: ModelSpec = {
  id: 'demo/new', name: 'New', contextWindow: 4096, maxContextWindow: 8192,
  reasoningEfforts: ['low', 'high'], input: ['text', 'image'],
}
const entry: Entry = {
  id: 'demo', binding: { kind: 'native', providerId: 'sample' }, protocol: 'openai-responses.v1', models: [model],
}
const expected = {
  id: model.id, name: model.name, contextWindow: model.contextWindow, input: model.input,
  reasoningEfforts: { low: 'low', high: 'high' },
}
const path = ['providers', entry.binding.providerId]

function session(fields: Record<string, SettingsNamespaceView['value']>, row = false) {
  const route: LlmConfigurableProvider = {
    provider: entry.binding.providerId, declared: false, displayName: 'Sample',
    settingsNs: row ? 'a-provider-row' : 'custom-adapter', settingsPath: row ? [] : path,
  }
  const profile = { api: 'openai-responses', apiKeyEnv: 'KEY_REF', baseURL: 'https://example.invalid', ...fields }
  const view: SettingsNamespaceView = {
    ns: route.settingsNs, revision: 42, applies: 'live', autoGenerate: false, schema: {}, secrets: [],
    value: row ? profile : { providers: { sample: profile } },
  }
  const settings = { writable: true, hasDocument: true, namespaces: [view] }
  const writes: { ns: string; ops: SettingsPathOpView[]; revision: number }[] = []
  const probes: unknown[] = []
  const installed = [{ id: 'a', maxTokens: 100 }, { id: 'b', contextWindow: 500 }]
  const remote: NativeRemote = {
    $on: () => () => {},
    models: { catalog: async () => { throw new Error('Unexpected catalog lookup') } },
    llm: {
      listConfigurableProviders: async () => ({ ok: true, value: [route] }),
      discoverModels: async (ns, request) => {
        probes.push({ ns, request })
        return { ok: true, value: installed }
      },
    },
    settings: {
      describe: async () => ({ ok: true, value: settings }),
      mutate: async (ns, ops, revision) => {
        writes.push({ ns, ops, revision })
        return { ok: true, value: view }
      },
    },
  }
  return { remote, route, settings, view, writes, probes, installed }
}

test('explicit lists append one entry without resending other settings or credentials', async () => {
  const models = [{ id: 'custom', compat: { supportsTemperature: false } }]
  const { remote, view, probes, writes } = session({ models })
  await addNative(remote, entry, model)
  assert.deepEqual(probes, [])
  assert.deepEqual(writes, [{ ns: view.ns, revision: view.revision, ops: [
    { op: 'set', path: [...path, 'models', String(models.length)], value: expected },
  ] }])
})

test('an implicit catalog retains all installed ids without turning capabilities into request defaults', async () => {
  const { remote, view, probes, writes, installed } = session({ models: [], modelOverrides: {} })
  await addNative(remote, entry, model)
  assert.deepEqual(probes, [{ ns: view.ns, request: { provider: entry.binding.providerId } }])
  assert.deepEqual(writes, [{ ns: view.ns, revision: view.revision, ops: [
    { op: 'set', path: [...path, 'models'], value: [...installed.map(({ id }) => ({ id })), expected] },
  ] }])
})

test('a standalone profile fills only missing fields and respects false and empty user choices', async () => {
  const existing = { id: model.id, name: 'Custom', input: [], reasoningEfforts: false, maxTokens: 256 }
  const { remote, view, writes } = session({ models: [existing] }, true)
  view.user = { models: [existing] }
  await addNative(remote, entry, model)
  assert.deepEqual(writes, [{ ns: view.ns, revision: view.revision, ops: [
    { op: 'set', path: ['models', '0', 'contextWindow'], value: model.contextWindow },
  ] }])
  view.value = { api: 'openai-responses', models: [{ ...existing, contextWindow: 8192 }] }
  await addNative(remote, entry, model)
  assert.equal(writes.length, 1)
})

test('standalone rows discover through the adapter and only apply the selected catalog facts', async () => {
  const { remote, view, probes, writes } = session({}, true)
  const selected = { ...model, reasoningEfforts: [] }
  await addNative(remote, { ...entry, models: [selected] }, { ...model, contextWindow: 1 })
  assert.deepEqual(probes, [{ ns: 'llm-pi-ai', request: { provider: entry.binding.providerId } }])
  assert.deepEqual(writes, [{ ns: view.ns, revision: view.revision, ops: [
    { op: 'set', path: ['models'], value: [{ id: 'a' }, { id: 'b' }, { ...expected, reasoningEfforts: false }] },
  ] }])
})

test('installed models use field overrides without replacing the catalog or editing a sibling', async () => {
  const { remote, view, writes, installed } = session({
    modelOverrides: { a: { name: 'Other' }, [model.id]: { name: 'Local', contextWindow: 200, input: [] } },
  })
  installed.push({ id: model.id, maxTokens: 512 })
  await addNative(remote, entry, model)
  const prefix = [...path, 'modelOverrides', model.id]
  assert.deepEqual(writes, [{ ns: view.ns, revision: view.revision, ops: [
    { op: 'set', path: [...prefix, 'input'], value: expected.input },
    { op: 'set', path: [...prefix, 'reasoningEfforts'], value: expected.reasoningEfforts },
  ] }])
})

test('unsafe routes, incompatible profiles, stale settings and destructive conversions never write', async () => {
  for (const alter of [
    (s: ReturnType<typeof session>) => { s.route.declared = true },
    (s: ReturnType<typeof session>) => { delete s.route.declared },
    (s: ReturnType<typeof session>) => { s.route.settingsPath = ['providers', 'other'] },
    (s: ReturnType<typeof session>) => { s.route.error = 'invalid profile' },
    (s: ReturnType<typeof session>) => { s.settings.writable = false },
    (s: ReturnType<typeof session>) => { s.view.ns = 'other' },
    (s: ReturnType<typeof session>) => { s.view.revision = NaN },
    (s: ReturnType<typeof session>) => { s.view.value = { providers: { sample: { api: 'openai-completions' } } } },
    (s: ReturnType<typeof session>) => { s.view.value = { providers: { sample: {} } } },
    (s: ReturnType<typeof session>) => { s.installed.length = 0 },
    (s: ReturnType<typeof session>) => { s.installed.push({ id: 'a', maxTokens: 1024 }) },
    (s: ReturnType<typeof session>) => { s.settings.namespaces.push(s.view) },
    (s: ReturnType<typeof session>) => { s.remote.llm.listConfigurableProviders = async () => ({ ok: true, value: [s.route, s.route] }) },
    (s: ReturnType<typeof session>) => { s.remote.llm.discoverModels = async () => ({ ok: false, error: { message: 'offline' } }) },
  ]) {
    const s = session({})
    alter(s)
    await assert.rejects(addNative(s.remote, entry, model))
    assert.equal(s.writes.length, 0)
  }
  const { remote, writes } = session({ modelOverrides: { a: { name: 'Keep' } } })
  await assert.rejects(addNative(remote, entry, model))
  await assert.rejects(addNative(remote, { ...entry, binding: { ...entry.binding, kind: 'plugin' } }, model))
  await assert.rejects(addNative(remote, entry, { ...model, id: 'unknown' }))
  assert.equal(writes.length, 0)
})

test('revision conflicts propagate without replay', async () => {
  const { remote } = session({ models: [{ id: 'other' }] })
  let count = 0
  remote.settings.mutate = async () => {
    count++
    return { ok: false, error: { code: 'settings/conflict', message: 'conflict' } }
  }
  await assert.rejects(addNative(remote, entry, model))
  assert.equal(count, 1)
})

test('only a confirmed native API can fill a missing profile, never replace another protocol', async () => {
  const { remote, view, writes } = session({})
  view.value = { providers: {} }
  await assert.rejects(addNative(remote, entry, model))
  await addNative(remote, entry, model, [entry.binding.providerId])
  assert.equal(writes.length, 1)
  view.value = { providers: { sample: { api: 'openai-completions' } } }
  await assert.rejects(addNative(remote, entry, model, [entry.binding.providerId]))
  assert.equal(writes.length, 1)
})
