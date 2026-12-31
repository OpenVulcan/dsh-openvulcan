import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { installDetails } from '../packages/harness/details.ts'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { accountRouteIds, goSupplementId } from '../packages/accounts/contracts.ts'
import { pickerGroups } from '../packages/model-manager/selector.ts'
import { brand, brandsFor, configuredGroups, moveProvider, providerRail } from '../packages/model-manager/brands.ts'
import { groupsFor, type Directory, type DirectoryRemote } from '../packages/harness/directory.ts'
import { ModelListing } from '../packages/model-manager/listing.ts'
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
  inherited: {}, windows: {}, inheritedWindows: {}, writable: true, revision: 4,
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

test('signed models join the original provider and remember opt-outs when the host adds them later', () => {
  const owner = 'qwen-token-plan-individual-cn'
  const route = accountRouteIds(owner).find(id => id !== owner)!
  const added = { ...model, id: 'added' }
  const group = { id: owner, name: 'Qwen', models: [model] }
  const signed = { id: route, name: 'Supplement', models: [added] }
  const catalog = { ...directory, groups: [group, signed] }
  const list = (view: Snapshot) => configuredGroups(groupsFor(catalog, [], view), new Map(), false)
  const original = list(snapshot)
  assert.deepEqual(original.map(g => g.id), [owner])
  const row = original.find(g => g.id === owner)?.models.find(m => m.id === added.id)
  assert(row?.visible && row.available)
  assert.equal(row.routeProvider, route)
  assert.equal(brand(route, '').id, brand(owner, '').id)
  const disabled = { ...snapshot, models: { [row.key]: false } }
  assert.equal(list(disabled).flatMap(g => g.models).find(m => m.id === added.id)?.visible, false)
  assert.deepEqual(pickerGroups(catalog.groups, disabled.models), [group])
  const upgraded = [{ ...group, models: [model, added] }]
  assert.deepEqual(pickerGroups(upgraded, disabled.models), [group])
  assert.deepEqual(pickerGroups(catalog.groups, {}, null, undefined, { [owner + '/' + added.id]: false }), [group])
})

test('Go supplement is part of the original account without changing its model routing keys', () => {
  const go = 'opencode-go'
  assert.equal(brand(goSupplementId, 'Supplement').id, brand(go, 'Go').id)
  const extra = 'ov-account-second'
  const missing = { ...model, id: 'vendor/future' }
  const catalog = { ...directory, default: { provider: goSupplementId, model: missing.id }, groups: [
    { id: go, name: 'Go', models: [model] },
    { id: goSupplementId, name: 'Supplement', models: [model, missing] },
    { id: extra, name: 'Second', models: [model, missing] },
  ] }
  const info = { sources: [], accounts: [{ id: extra, provider: go, label: 'Second', ready: true, blocked: false }] }
  const groups = groupsFor(catalog, [], snapshot)
  const library = configuredGroups(groups, new Map(), false)
  const services = brandsFor(library, info, '').flatMap(b => b.services)
  assert.deepEqual(services.map(s => s.id), [go])
  const routes = services.flatMap(s => s.routes)
  assert.deepEqual(routes.map(r => r.group.id).sort(), [go, extra].sort())
  const original = routes.find(r => r.group.id === go)!.group
  const supplement = original.models.find(m => m.id === missing.id)
  assert.equal(original.models.length, 2)
  assert.equal(supplement?.routeProvider, goSupplementId)
  assert.equal(supplement?.key, goSupplementId + '/' + missing.id)
  assert(supplement?.isDefault)
  assert.equal(groups.find(g => g.id === go)?.models.length, 1)
  assert.deepEqual(pickerGroups(catalog.groups, {}, info).find(g => g.id === goSupplementId)?.models, [missing])
  const removed = { ...info, sources: [{ id: go, name: 'Go', binding: 'x', key: true, oauth: false,
    interactive: false, hasProfile: false }] }
  assert(!pickerGroups(catalog.groups, {}, removed).some(g => g.id === goSupplementId))
  assert.deepEqual(configuredGroups(groups.filter(g => g.id !== go), new Map(), false).map(g => g.id), [extra])
  const flags = { [go]: false }
  assert.deepEqual(pickerGroups(catalog.groups, {}, info, flags).map(g => g.id), [extra])
  assert(groupsFor(catalog, [], { ...snapshot, modelAccounts: flags })
    .find(g => g.id === goSupplementId)?.models.every(m => !m.accountEnabled))
  assert(!pickerGroups(catalog.groups, {}, info, { [goSupplementId]: false }).some(g => g.id === goSupplementId))
})

test('internal account routes never become providers when the directory is late, unavailable or stale', () => {
  const services = ['minimax', 'minimax-cn', 'open-design', 'open-design-account',
    'stepfun-cn', 'stepfun-global', 'stepfun-plan-cn', 'stepfun-plan-global', 'custom']
  const accounts = services.map(provider => ({
    id: 'ov-account-' + provider, provider, label: 'Work', ready: true, blocked: false,
  }))
  const originals = ['minimax-cn', 'custom']
  const live = [...originals, ...accounts.map(a => a.id)].map(id => ({ id, name: 'Vendor', models: [model] }))
  const groups = groupsFor({ ...directory, groups: live }, [], snapshot)
  for (const info of [undefined, { accounts: [], sources: [] }, { accounts: accounts.slice(1), sources: [] },
    { accounts, sources: [] }]) {
    const entries = brandsFor(groups, info, '').flatMap(b => b.services)
    const known = info?.accounts ?? []
    assert.deepEqual(entries.map(e => e.id).sort(), [...new Set([...originals, ...known.map(a => a.provider)])].sort())
    for (const entry of entries) {
      const expected = [...originals.filter(id => id === entry.id), ...known.filter(a => a.provider === entry.id).map(a => a.id)]
      assert.deepEqual(entry.routes.map(r => r.group.id).sort(), expected.sort())
    }
    assert.deepEqual(pickerGroups(live, {}, info).map(g => g.id), [...originals, ...known.map(a => a.id)])
  }
})

test('a host-configured provider that owns a reserved supplement ID stays independent', () => {
  const native = 'opencode-go'
  const id = goSupplementId
  const route = { provider: id, displayName: id, settingsNs: 'pi', settingsPath: ['providers', id], declared: true }
  const profile = { route, configured: true, data: {}, namespace: {} as SettingsNamespaceView, removable: true }
  const info = { sources: [{ id, name: id, key: true, binding: 'x', interactive: false, oauth: false }], accounts: [] }
  const live = [native, id].map(id => ({ id, name: 'Vendor', models: [model] }))
  const flags = { [native]: false }
  const groups = groupsFor({ ...directory, groups: live }, [], { ...snapshot, modelAccounts: flags }, undefined, info)
  const library = configuredGroups(groups, new Map([[id, profile]]), false)
  assert.deepEqual(library.map(g => g.id), [native, id])
  assert(library.find(g => g.id === id)?.models.every(row => row.accountEnabled))
  assert.deepEqual(accountRouteIds(native, info), [native])
  assert.deepEqual(pickerGroups(live, {}, info, flags).map(g => g.id), [id])
})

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
  assert.deepEqual(writes.findLast(w => w.ns === 'agent-default-model')?.ops.find(op => op.path.includes('reasoningEffort')),
    { op: 'set', path: ['reasoningEffort'], value: 'high' })
  const path = ['reasoningDefaults', managed.id + '/' + model.id]
  assert.deepEqual(writes.at(-1)?.ops, [{ op: 'set', path, value: 'high' }])
  const saved = { ...snapshot, reasoningDefaults: { [managed.id + '/' + model.id]: 'high' } }
  await setDefault(remote, saved, managed.id, model.id)
  assert.deepEqual(writes.at(-1)?.ops, [{ op: 'unset', path }])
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

test('the management library retains a whole withdrawn group without advertising it to selectors', () => {
  const published = { ...directory, groups: [] }
  const library = { groups: [external], inputs: new Map() }
  const groups = groupsFor(published, [], snapshot, library)
  const row = groups.find(group => group.id === external.id)?.models.find(m => m.id === model.id)
  assert(row && !row.visible && !row.available && row.isDefault)
  assert.deepEqual(pickerGroups(published.groups, snapshot.models), [])
  const restored = groupsFor(directory, [], { ...snapshot, models: {} }, library)
  const active = restored.find(group => group.id === external.id)?.models.filter(m => m.visible && m.available)
  assert.equal(active?.length, 1)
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

test('model management shares pending and ready listings but drops stale, partial and failed reads', async t => {
  const events = new Map<string, (ns?: string) => void>()
  let reads = 0, raw = 0, fail = false, partial = false, now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const remote = {
    $on(name: string, listener: () => void) { events.set(name, listener); return () => events.delete(name) },
    models: { async catalog() {
      reads++
      return { ok: true, value: { ...directory, failures: fail ? [{ id: 'offline', message: 'failed' }] : [] } }
    } },
  } as unknown as DirectoryRemote
  const listing = new ModelListing()
  const signal = new AbortController().signal
  const detach = listing.attach(remote)
  const read = (reuse = true) => listing.read(remote, signal, reuse)
  let release!: (r: Response) => void
  t.mock.method(globalThis, 'fetch', async () => {
    if (++raw === 1) return new Promise<Response>(resolve => { release = resolve })
    return Response.json([managed], { headers: partial ? { 'X-OpenVulcan-Partial': '1' } : {} })
  })
  const slow = read()
  assert.equal(read(), slow)
  events.get('credentials/record-updated')!()
  const latest = await read()
  release(Response.json([external]))
  await slow
  events.get('settings/document-updated')!('locale')
  assert.equal(await read(), latest)
  assert.equal(raw, 2)
  assert.equal(reads, 2)
  for (const event of ['llm/models-updated','llm/adapters-updated','credentials/reference-updated','settings/document-updated']) {
    const before = await read()
    events.get(event)!('llm-pi-ai')
    assert.notEqual(await read(), before)
  }
  const forced = await read(false)
  assert.equal(await read(), forced)
  now += 24 * 60 * 60_000
  assert.equal(await read(), forced)
  partial = true
  const incomplete = await read(false)
  partial = false
  fail = true
  const outage = await read()
  assert.notEqual(outage, incomplete)
  fail = false
  assert.notEqual(await read(), outage)
  assert.equal(raw, reads)
  detach()
  assert.equal(events.size, 0)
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
  const withdrawn = { ...model, id: 'withdrawn', provider: external.id, options: { apiKey: 'private' } }
  installDetails(host as unknown as Context, async provider => {
    if (provider !== external.id) throw new Error('private library error')
    return [withdrawn]
  })
  assert(route)
  const handler = route
  const request = (body: unknown, authorized = true) => handler.fetch(new Request('http://localhost' + handler.path, {
    method: 'POST', body: JSON.stringify(body), headers: authorized ? { 'X-OpenVulcan': '1' } : {},
  }))
  const selected = { provider: external.id, model: model.id }
  assert.equal((await request({ action: 'library' }, false)).status, 403)
  const listing = await request({ action: 'library' })
  assert.equal(listing.headers.get('X-OpenVulcan-Partial'), '1')
  assert.equal(listing.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await listing.json(), [{ ...external, models: [{ ...model, id: withdrawn.id }] }])
  assert.equal((await request(selected, false)).status, 403)
  assert.equal((await request({ provider: external.id })).status, 400)
  assert.equal(lookups, 0)
  const capabilities = await request({ action: 'inputs' })
  assert.deepEqual(await capabilities.json(), [['native/shared/model', ['text']]])
  assert.equal(lookups, 1)
  assert.equal(resolve, 0)
  assert.equal((await request({ ...selected, model: withdrawn.id })).status, 404)
  assert.equal(resolve, 0)
  const result = await request(selected)
  assert.equal(result.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await result.json(), { contextWindow: 65536, defaultMaxTokens: 8192, input: ['text'] })
  const failure = await request({ ...selected, provider: 'broken' })
  assert.equal(failure.status, 409)
  assert.equal(await failure.text(), '')
})
