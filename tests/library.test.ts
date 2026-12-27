import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { installDetails } from '../packages/harness/details.ts'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { brandsFor, moveProvider, providerRail } from '../packages/model-manager/brands.ts'
import { groupsFor, type Directory } from '../packages/harness/directory.ts'
import { setDefault, type Snapshot } from '../packages/harness/settings.ts'

const model = { name: 'Example', id: 'shared/model', description: 'Shared name' }
const managed = { name: 'Local', id: 'local', models: [model, { ...model, id: 'hidden' }] }
const external = { name: 'Other', id: 'native', models: [model] }
const directory: Directory = {
  groups: [{ ...managed, models: [{ ...model, reasoning: { efforts: [{ name: 'High', id: 'high' }] } }] }, external],
  failures: [], default: { provider: 'native', model: model.id },
}
const snapshot: Snapshot = {
  defaults: { revision: 8, user: { reasoningEffort: 'high' } },
  models: { 'local/hidden': false, 'native/shared/model': false },
  inherited: {}, media: {}, inheritedMedia: {}, windows: {}, inheritedWindows: {}, writable: true, revision: 4,
}

test('model groups preserve hidden rows, provider identity and per-route visibility', () => {
  const groups = groupsFor(directory, [managed], snapshot)
  assert.equal(groups.length, 2)
  const rows = groups.flatMap(group => group.models)
  assert.equal(rows.length, 3)
  const hidden = rows.find(row => row.id === 'hidden')
  assert(hidden && !hidden.visible && !hidden.available)
  const active = rows.filter(row => row.visible)
  assert.equal(active.length, 1)
  const native = rows.find(row => row.isDefault)
  assert(native && !native.visible && native.available && native.key === 'native/shared/model')
  const matching = (query: string) => brandsFor(groups, undefined, query)
    .flatMap(brand => brand.services.flatMap(service => service.routes.map(r => r.group)))
  assert.deepEqual(matching('  NaTiVe/shared  '), groups.filter(group => group.id === 'native'))
  assert.deepEqual(matching('other'), groups.filter(group => group.id === 'native'))
  assert.deepEqual(matching('hidden').flatMap(group => group.models), [hidden])
})

test('provider order keeps hidden slots, restores returning providers and appends new brands', () => {
  const all = ['a', 'b', 'c', 'd'].map(id => ({ id, name: id, services: [] }))
  const initial = providerRail(all, all)
  assert.deepEqual(initial.brands, all)
  const visible = all.filter(b => ['a', 'c', 'd'].includes(b.id))
  const { order, brands } = providerRail(all, visible, ['a', 'b', 'missing', 'c', 'b'])
  assert.deepEqual(order, ['a', 'b', 'missing', 'c', 'd'])
  const up = moveProvider(order, brands, 'd', 'a', false)
  assert.deepEqual(up, ['d', 'b', 'missing', 'a', 'c'])
  const available = [...all, { id: 'missing', name: 'Back', services: [] }]
  const restored = providerRail(available, available, up)
  assert.deepEqual(restored.brands.map(b => b.id), ['d', 'b', 'missing', 'a', 'c'])
  const down = moveProvider(order, brands, 'a', 'd', true)
  assert.deepEqual(down, ['c', 'b', 'missing', 'd', 'a'])
  assert.equal(moveProvider(order, brands, 'a', 'c', false), undefined)
  assert.equal(moveProvider(order, brands, 'c', 'a', true), undefined)
  assert.equal(moveProvider(order, brands, 'a', 'a', true), undefined)
  assert.equal(moveProvider(order, brands, 'b', 'd', true), undefined)
  assert.deepEqual(order, ['a', 'b', 'missing', 'c', 'd'])
})

function session() {
  const writes: { ns: string; ops: SettingsPathOpView[]; revision: number }[] = []
  const remote: Parameters<typeof setDefault>[0] = {
    models: { catalog: async () => ({ ok: true, value: directory }) },
    settings: {
      describe: async () => { throw new Error('unexpected lookup') },
      mutate: async (ns, ops, revision) => {
        writes.push({ ns, ops, revision })
        return { ok: true, value: {
          ns, applies: 'live', autoGenerate: false, schema: {}, revision: revision + 1, secrets: [], value: {},
        } }
      },
    },
  }
  return { remote, writes }
}

test('supplier grouping keeps same-name models under their service and selected account', () => {
  const ids = ['openai-codex', 'openai', 'openvulcan-chatgpt', 'ov-account-work', 'my-openai']
  const groups = groupsFor({ ...directory, groups: ids.map(id => ({ id, name: id, models: [model] })) }, [], snapshot)
  const info = { sources: [], accounts: [
    { id: 'ov-account-work', provider: 'openai-codex', label: 'Work', ready: true, blocked: false },
  ] }
  const suppliers = brandsFor(groups, info, '')
  assert.equal(suppliers.length, 2)
  assert(suppliers.some(b => b.id === 'my-openai'))
  const openai = suppliers.find(b => b.id === 'openai')
  assert.deepEqual(openai?.services.map(s => s.id), ['openvulcan-chatgpt', 'openai', 'openai-codex'])
  const keys = openai?.services.flatMap(s => s.routes.flatMap(r => r.group.models.map(m => m.key)))
  assert.equal(new Set(keys).size, 4)
  const filtered = brandsFor(groups, info, 'work').flatMap(b => b.services.flatMap(s => s.routes))
  assert.deepEqual(filtered.map(r => r.group.id), ['ov-account-work'])
})

test('three OpenAI services keep equal account names and model IDs local to each service', () => {
  const services = ['openvulcan-chatgpt', 'openai', 'openai-codex']
  const accounts = services.map(provider => ({ provider, id: 'extra-' + provider, label: 'Work', ready: true, blocked: false }))
  const ids = [...services, ...accounts.map(account => account.id)]
  const owner = { ...directory, groups: ids.map(id => ({ id, name: id, models: [model] })) }
  const groups = groupsFor(owner, [], { ...snapshot, modelAccounts: { 'extra-openai': false },
    models: { ['extra-openai-codex/' + model.id]: false } })
  const brand = brandsFor(groups, { sources: [], accounts }, '').find(b => b.id === 'openai')
  assert.deepEqual(brand?.services.map(s => s.id), services)
  for (const service of brand!.services) {
    const alias = 'extra-' + service.id
    assert.deepEqual(service.routes.map(r => r.group.id), [service.id, alias])
    for (const { group } of service.routes) {
      const item = group.models.find(row => row.id === model.id)
      assert.equal(item?.accountEnabled, group.id !== 'extra-openai')
      assert.equal(item?.visible, group.id !== 'extra-openai-codex')
    }
  }
})

test('default change atomically replaces the route and clears a previous effort', async () => {
  const { remote, writes } = session()
  await setDefault(remote, snapshot, external.id, model.id)
  assert.deepEqual(writes, [{ ns: 'agent-default-model', revision: 8, ops: [
    { op: 'set', path: ['provider'], value: external.id },
    { op: 'set', path: ['model'], value: model.id },
    { op: 'unset', path: ['reasoningEffort'] },
  ] }])
  await setDefault(remote, snapshot, managed.id, model.id, 'high')
  assert.deepEqual(writes.at(-1)?.ops.find(op => op.path.includes('reasoningEffort')),
    { op: 'set', path: ['reasoningEffort'], value: 'high' })
})

test('stale models, unsupported reasoning, inherited effort and read-only profiles fail before writing', async () => {
  const { remote, writes } = session()
  await assert.rejects(setDefault(remote, snapshot, managed.id, 'hidden'))
  await assert.rejects(setDefault(remote, snapshot, external.id, model.id, 'high'))
  await assert.rejects(setDefault(remote, { ...snapshot, defaults: { revision: 7, base: { reasoningEffort: 'high' } } },
    external.id, model.id))
  await assert.rejects(setDefault(remote, { ...snapshot, writable: false }, external.id, model.id))
  await assert.rejects(setDefault(remote, { ...snapshot, defaults: undefined }, external.id, model.id))
  assert.equal(writes.length, 0)
})

test('a conflicting default change is never replayed against newer settings', async () => {
  const { remote } = session()
  let attempts = 0
  remote.settings.mutate = async () => {
    attempts++
    return { ok: false, error: { code: 'settings/conflict', message: 'conflict' } }
  }
  await assert.rejects(setDefault(remote, snapshot, external.id, model.id))
  assert.equal(attempts, 1)
})

test('model details require a listed route and expose only declared capabilities', async () => {
  let lookups = 0
  let resolve = 0
  type Route = Parameters<Context['connection']['fetch']['register']>[0]
  let route: Route | undefined
  const host = {
    inject(_names: string[], setup: (ctx: object) => void) {
      setup({
        effect: (register: () => void) => register(),
        connection: { fetch: { register: (handler: Route) => { route = handler } } },
      })
    },
    llm: {
      listProviders: () => [external, { id: 'offline' }],
      listModels: async (provider: string) => {
        if (provider === 'offline') throw new Error('private adapter error')
        lookups++
        return [{ id: model.id, inputModalities: ['text'] }]
      },
      resolveModelInfo: async (provider: string) => {
        resolve++
        if (provider === 'broken') throw new Error('private adapter error')
        return { context: { contextWindow: 65536 }, defaultMaxTokens: 8192, options: { apiKey: 'private' } }
      },
    },
  }
  installDetails(host as unknown as Context)
  assert(route)
  const handler = route
  const request = (body: unknown, authorized = true) => handler.fetch(new Request('http://localhost' + handler.path, {
    method: 'POST', body: JSON.stringify(body), headers: authorized ? { 'X-OpenVulcan': '1' } : {},
  }))
  const selected = { provider: external.id, model: model.id }
  assert.equal((await request(selected, false)).status, 403)
  assert.equal((await request({ provider: external.id })).status, 400)
  assert.equal(lookups, 0)
  const capabilities = await request({ action: 'inputs' })
  assert.deepEqual(await capabilities.json(), [['native/shared/model', ['text']]])
  assert.equal(lookups, 1)
  assert.equal(resolve, 0)
  assert.equal((await request({ ...selected, model: 'missing' })).status, 404)
  assert.equal(resolve, 0)
  const result = await request(selected)
  assert.equal(result.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await result.json(), { contextWindow: 65536, defaultMaxTokens: 8192, input: ['text'] })
  const failure = await request({ ...selected, provider: 'broken' })
  assert.equal(failure.status, 409)
  assert.equal(await failure.text(), '')
})
