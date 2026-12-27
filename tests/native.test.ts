import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm/types'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { addNative, canSupplementNative, type NativeCatalog, type NativeRemote } from '../packages/harness/native.ts'
import type { Entry, ModelApi, ModelSpec } from '../packages/model-catalog/runtime.ts'
import { nativeModels } from '../packages/model-catalog/host.ts'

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

function nativeSession(api: ModelApi, known = true, spec: ModelSpec = { ...model, api }) {
  const result = session({ api, modelOverrides: { a: { name: 'Preserve sibling' } } })
  if (known) result.installed.push({ id: spec.id, maxTokens: 512 })
  const selected: Entry = { ...entry, protocol: 'pi-ai.v1', models: [spec] }
  const native: NativeCatalog = { sample: { api, baseURL: 'https://example.invalid',
    models: [...result.installed.map(item => ({ id: item.id, api }))] } }
  return { ...result, selected, spec, native }
}

test('native pi-ai supplements exact installed IDs across all four protocols without replacing user settings', async () => {
  for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'] as const) {
    const state = nativeSession(api)
    state.view.user = { providers: { sample: { modelOverrides: { [model.id]: { name: 'User name' } } } } }
    state.view.value = { providers: { sample: { api, baseURL: 'https://example.invalid',
      modelOverrides: { a: { name: 'Preserve sibling' }, [model.id]: { name: 'User name', input: [] } } } } }
    await addNative(state.remote, state.selected, state.spec, [], state.native)
    assert(canSupplementNative(state.selected, state.spec, state.native))
    assert.equal(state.writes.length, 1)
    const fields = state.writes[0]!.ops
    assert(fields.every(op => op.path.includes(model.id)))
    assert(!fields.some(op => ['api', 'models', 'name', 'baseURL', 'apiKeyEnv'].includes(op.path.at(-1)!)))
    assert(fields.some(op => op.path.at(-1) === 'input'))
  }
})

test('mixed native catalogs only supplement a known model with its exact protocol', async () => {
  const state = nativeSession('anthropic-messages')
  state.view.value = { providers: { sample: { modelOverrides: { a: { name: 'Preserve sibling' } } } } }
  state.native.sample = { models: state.installed.map(item => ({ id: item.id,
    api: item.id === model.id ? 'anthropic-messages' : 'openai-completions' })) }
  assert(canSupplementNative(state.selected, state.spec, state.native))
  await addNative(state.remote, state.selected, state.spec, [], state.native)
  assert.equal(state.writes.length, 1)
  state.native.sample.models.find(item => item.id === model.id)!.api = 'openai-responses'
  assert(!canSupplementNative(state.selected, state.spec, state.native))
  await assert.rejects(addNative(state.remote, state.selected, state.spec, [], state.native))
  assert.equal(state.writes.length, 1)
})

test('missing native models require one shared protocol and exact endpoint without displacing overrides', async () => {
  const state = nativeSession('openai-completions', false)
  const reset = () => { state.view.value = { providers: { sample: { api: 'openai-completions', baseURL: 'https://example.invalid' } } } }
  await assert.rejects(addNative(state.remote, state.selected, state.spec, [], state.native))
  assert.equal(state.writes.length, 0)
  reset()
  await addNative(state.remote, state.selected, state.spec, [], state.native)
  assert.equal(state.writes.length, 1)
  assert.equal(state.writes[0]!.ops[0]!.path.at(-1), 'models')
  for (const facts of [
    { models: state.native.sample!.models },
    { models: state.native.sample!.models, api: 'anthropic-messages' as const, baseURL: 'https://example.invalid' },
    { models: state.native.sample!.models, api: 'openai-completions' as const },
  ]) {
    assert(!canSupplementNative(state.selected, state.spec, { sample: facts }))
    await assert.rejects(addNative(state.remote, state.selected, state.spec, [], { sample: facts }))
  }
  state.view.value = { providers: { sample: { api: 'openai-completions', baseURL: 'https://other.invalid' } } }
  await assert.rejects(addNative(state.remote, state.selected, state.spec, [], state.native))
  assert.equal(state.writes.length, 1)
})

test('shared context/output ceilings and undisclosed output do not become request token reservations', async () => {
  for (const limit of [undefined, model.contextWindow, model.maxContextWindow]) {
    const spec = { ...model, api: 'openai-completions' as const, maxOutputTokens: limit }
    const state = nativeSession('openai-completions', true, spec)
    await addNative(state.remote, state.selected, state.spec, [], state.native)
    assert(!state.writes.flatMap(w => w.ops).some(op => ['maxTokens', 'defaultMaxTokens'].includes(op.path.at(-1)!)))
  }
  const spec = { ...model, api: 'openai-completions' as const, maxOutputTokens: 1024 }
  const state = nativeSession('openai-completions', true, spec)
  await addNative(state.remote, state.selected, state.spec, [], state.native)
  assert(state.writes.flatMap(w => w.ops).some(op => op.path.at(-1) === 'maxTokens' && op.op === 'set' && op.value === 1024))
})

test('a native catalog change between listing and supplementation cannot rewrite another model', async () => {
  const state = nativeSession('anthropic-messages')
  state.installed.splice(state.installed.findIndex(item => item.id === model.id), 1)
  await assert.rejects(addNative(state.remote, state.selected, state.spec, [], state.native))
  assert.equal(state.writes.length, 0)
})

test('host metadata identifies exact mixed-model protocols without offering a missing model route', () => {
  const catalog = { info: () => ({ providers: [{ installed: { entries: [
    { binding: { kind: 'native', providerId: 'opencode-go' } },
    { binding: { kind: 'native', providerId: 'minimax-cn' } },
  ] } }] }) } as Parameters<typeof nativeModels>[0]
  const metadata = nativeModels(catalog)
  const go = metadata['opencode-go']
  assert(go?.models.length)
  assert(new Set(go.models.map(item => item.api)).size > 1)
  assert.equal(go.api, undefined)
  assert.equal(go.baseURL, undefined)
  const mini = metadata['minimax-cn']
  assert(mini?.models.length)
  assert.equal(mini.api, 'anthropic-messages')
  assert.equal(mini.baseURL, 'https://api.minimaxi.com/anthropic')
})
