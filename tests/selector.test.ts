import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { bindSelector, pickerCatalog, pickerGroups, type PickerCatalog } from '../packages/model-manager/selector.ts'
import { brandsFor } from '../packages/model-manager/brands.ts'
import type { Visibility } from '../packages/core/catalog.ts'

const model = { id: 'same/model', name: 'Example', reasoning: { efforts: [{ id: 'high', name: 'High' }] } }
const other = { id: 'other', name: 'Other' }
const source = {
  groups: [{ id: 'host', name: 'Native', models: [model, other] },
    { id: 'alias', name: 'Work', models: [model] }],
  default: { provider: 'host', model: model.id },
  routableProviders: ['host', 'alias'],
  failures: [{ id: 'down', name: 'Failed', message: 'Unavailable' }],
}

function store<T>(state: T) {
  const listeners = new Set<() => void>()
  return {
    subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn) },
    getSnapshot: () => state,
    set(next: T) { state = next; for (const fn of listeners) fn() },
  }
}

test('native selection filters exact account keys without altering original, default or failures', () => {
  const filtered = pickerCatalog(source, { 'host/same/model': false })
  assert.deepEqual(filtered.groups.find(g => g.id === 'host')?.models, [other])
  assert.deepEqual(filtered.groups.find(g => g.id === 'alias')?.models, [model])
  assert.deepEqual(source.groups.find(g => g.id === 'host')?.models, [model, other])
  assert.equal(filtered.default, source.default)
  assert.equal(filtered.failures, source.failures)
  assert.equal(pickerCatalog(source, {}), source)
})

test('auxiliary and session pickers share model visibility, account availability and route identity', () => {
  const flags = { 'host/same/model': false }
  for (const [ready, blocked, disabled, expected] of [
    [true, false, false, true], [true, false, true, false], [false, false, false, false], [true, true, false, false],
  ] as const) {
    const directory = { sources: [], accounts: [{ id: 'alias', provider: 'host', label: 'Work', ready, blocked }] }
    const enabled = { alias: !disabled }
    const groups = pickerGroups(source.groups, flags, directory, enabled)
    assert.deepEqual(groups, pickerCatalog(source, flags, directory, enabled).groups)
    assert.deepEqual(groups.find(g => g.id === 'host')?.models, [other])
    assert.equal(groups.some(g => g.id === 'alias'), expected)
  }
  assert.equal(pickerGroups(source.groups, {}, undefined, { host: false, alias: false }).length, 0)
})

test('selector restores hidden groups after reload, generation replacement, re-enable and disposal', () => {
  const preferences = store({ status: 'ready', value: { models: { 'alias/same/model': false } as Visibility } })
  const live = store<ReturnType<PickerCatalog['getSnapshot']>>({ value: source })
  const stop = bindSelector(live, preferences)
  const read = () => live.getSnapshot().value
  assert.deepEqual(read()?.routableProviders, ['host'])
  live.set({ value: read() })
  preferences.set({ status: 'ready', value: { models: {} } })
  assert.equal(read(), source)
  preferences.set({ status: 'ready', value: { models: { 'alias/same/model': false } } })
  live.set({ value: null })
  assert.equal(read(), null)
  const latest = { ...source, groups: source.groups.filter(g => g.id === 'alias'), routableProviders: ['alias'] }
  live.set({ value: latest })
  assert.deepEqual(read()?.groups, [])
  assert.deepEqual(read()?.routableProviders, [])
  stop()
  assert.equal(read(), latest)
  live.set({ value: source })
  assert.equal(read(), source)
})

test('account visibility suppresses a whole route without losing its per-model flags or sibling', () => {
  const models = { 'host/other': false }
  const preferences = store({ status: 'ready', value: { models, modelAccounts: {} as Visibility } })
  const live = store<ReturnType<PickerCatalog['getSnapshot']>>({ value: source })
  const stop = bindSelector(live, preferences)
  const read = () => live.getSnapshot().value
  preferences.set({ status: 'ready', value: { models, modelAccounts: { host: false } } })
  assert.deepEqual(read()?.routableProviders, ['alias'])
  assert.deepEqual(read()?.groups.map(g => g.id), ['alias'])
  live.set({ value: { ...source } })
  assert.deepEqual(read()?.routableProviders, ['alias'])
  preferences.set({ status: 'ready', value: { models, modelAccounts: {} } })
  assert.deepEqual(read()?.groups.find(g => g.id === 'host')?.models, [model])
  assert.equal(read()?.default, source.default)
  stop()
  assert.deepEqual(read()?.groups, source.groups)
})

test('original names update in place, remain distinct from aliases and reset on disposal', () => {
  const names = store({ sources: [{ id: 'host', name: 'Native', binding: 'bound', key: true, oauth: false,
    interactive: false, originalLabel: 'Personal' }], accounts: [] })
  const live = store<ReturnType<PickerCatalog['getSnapshot']>>({ value: source })
  const stop = bindSelector(live, store({ status: 'ready', value: { models: {} } }), names)
  const label = (id: string) => live.getSnapshot().value?.groups.find(g => g.id === id)?.name
  assert.equal(label('host'), 'Native · Personal')
  assert.equal(label('alias'), 'Work')
  names.set({ sources: names.getSnapshot().sources.map(s => ({ ...s, originalLabel: 'Home' })), accounts: [] })
  assert.equal(label('host'), 'Native · Home')
  stop()
  assert.equal(live.getSnapshot().value, source)
})

test('picker uses service display names for raw ids and keeps custom group names and routing', () => {
  const raw = { ...source, groups: source.groups.map(g => g.id === 'host' ? { ...g, name: g.id } : g) }
  const directory = { sources: raw.groups.map(g => ({ id: g.id, name: 'Display', binding: 'bound',
    key: true, oauth: false, interactive: false })), accounts: [] }
  const result = pickerCatalog(raw, {}, directory)
  assert.equal(result.groups.find(g => g.id === 'host')?.name, 'Display')
  assert.equal(result.groups.find(g => g.id === 'alias')?.name, 'Work')
  assert.deepEqual(result.routableProviders, raw.routableProviders)
  assert.equal(raw.groups.find(g => g.id === 'host')?.name, 'host')
})

test('an orphaned account keeps its card for removal without inheriting models from a changed binding', () => {
  const row = { id: 'orphan-id', label: 'Work', ready: false, blocked: true, provider: 'custom' }
  const services = brandsFor([], { sources: [], accounts: [row] }, 'Work').flatMap(b => b.services)
  assert.deepEqual(services.find(s => s.id === 'custom')?.routes.map(r => r.group), [
    { id: row.id, name: row.provider, models: [] },
  ])
})

test('entry and entry-model visibility mask all aliases independently of account selections', () => {
  const directory = { sources: [], accounts: [{ id: 'alias', provider: 'host', label: 'Work', ready: true, blocked: false }] }
  const catalog = { ...source, groups: [...source.groups, { id: 'api', name: 'API', models: [model] }],
    routableProviders: [...source.routableProviders, 'api'] }
  const flags = { 'host/other': false }
  const preferences = store({ status: 'ready', value: { models: flags, selectorServices: {} as Visibility } })
  const live = store<ReturnType<PickerCatalog['getSnapshot']>>({ value: catalog })
  const dispose = bindSelector(live, preferences, store(directory))
  for (const selectorServices of [{ host: false }, { ['host/' + model.id]: false }, {}] as Visibility[]) {
    preferences.set({ status: 'ready', value: { models: flags, selectorServices } })
    const current = live.getSnapshot().value!
    assert.deepEqual(current.groups, pickerGroups(catalog.groups, flags, directory, {}, selectorServices))
    assert.deepEqual(current.routableProviders, Object.keys(selectorServices).length ? ['api'] : ['host', 'alias', 'api'])
    assert(!current.groups.some(g => g.models.includes(other)))
  }
  dispose()
  assert.equal(live.getSnapshot().value, catalog)
})
