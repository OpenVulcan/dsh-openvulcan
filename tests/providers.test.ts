import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import { brandsFor, configuredGroups } from '../packages/model-manager/brands.ts'
import { changes, commitProfile, customProfile, piNamespace, profileFor, removeProfile, type ModelRemote } from '../packages/harness/providers.ts'
import { codexId, goSupplementId, platformId } from '../packages/accounts/contracts.ts'
import { planId } from '../packages/provider-chatgpt/contracts.ts'

function namespace(): SettingsNamespaceView {
  return { ns: piNamespace, revision: 12, schema: {}, applies: 'live', autoGenerate: false, secrets: [],
    value: { providers: { [codexId]: {}, custom: { displayName: 'Custom', apiKeyEnv: 'EXISTING' } } },
    user: { providers: { custom: { displayName: 'Custom', apiKeyEnv: 'EXISTING' } } },
    base: { providers: { [codexId]: {} } } }
}
function profile(provider: string) {
  return profileFor({ provider, displayName: provider, settingsNs: piNamespace,
    settingsPath: ['providers', provider], declared: false }, namespace())
}

test('only configured entries appear, even if a supported adapter has a group or a configured service has no models', () => {
  const rows = new Map(['openai', codexId, 'custom', platformId].map(id => [id, profile(id)]))
  const groups = ['openai', planId, platformId].map(id => ({ id, name: id, models: [] }))
  const library = configuredGroups(groups, rows, false)
  assert.deepEqual(library.map(group => group.id).sort(), ['custom', codexId])
  const withPlan = configuredGroups(groups, rows, true)
  assert.deepEqual(brandsFor(withPlan, undefined, '').find(b => b.id === 'openai')?.services.map(s => s.id), [planId, codexId])
  const directory = {
    accounts: [{ id: 'secondary', blocked: false, label: 'Work', provider: 'openai', ready: true }],
    sources: [{ id: 'not-configured', name: 'Unused', binding: 'unused', key: true, oauth: false, interactive: false }],
  }
  const brand = brandsFor(library, directory, 'work')
  assert.deepEqual(brand.flatMap(b => b.services.flatMap(s => s.routes.map(r => r.group.id))), ['secondary'])
  assert.equal(brandsFor(library, directory, 'unused').length, 0)
})

test('a named native account stays searchable on its original route without adding an unconfigured service', () => {
  const source = { id: 'custom', name: 'Vendor', key: true, binding: 'id', interactive: false, oauth: false, originalLabel: 'Home' }
  const directory = { sources: [source], accounts: [
    { id: 'secondary', blocked: false, label: 'Work', provider: source.id, ready: true },
  ] }
  const group = { id: source.id, name: source.name, models: [] }
  const accounts = (configured: boolean, query: string) => brandsFor(configured ? [group] : [], directory, query)
    .flatMap(b => b.services.flatMap(s => s.routes.map(r => [r.group.id, r.label])))
  assert.deepEqual(accounts(true, ''), [['custom', 'Home'], ['secondary', 'Work']])
  assert.deepEqual(accounts(true, 'home'), [['custom', 'Home']])
  assert.deepEqual(accounts(false, 'home'), [])
})

test('provider creation rejects reserved ids, existing and colliding keys, even without a catalog entry', () => {
  for (const id of ['custom', codexId, 'bad/id', 'ov-account-one', goSupplementId, planId, 'same-key', 'constructor..']) {
    assert.throws(() => customProfile(namespace(), id, new Set(['same_key'])))
  }
  assert.deepEqual(changes(profile('openai'), {}, false), [{ op: 'set', path: ['providers', 'openai'], value: {} }])
  const created = customProfile(namespace(), 'my-new-route', new Set())
  assert.deepEqual(changes(created, { api: 'openai-completions' }, true), [{
    op: 'set', path: ['providers', 'my-new-route'], value: { api: 'openai-completions', apiKeyEnv: 'MY_NEW_ROUTE_API_KEY' },
  }])
})

test('profile edits keep untouched fields, never store a secret on conflict or replay a partial save', async () => {
  const updates: unknown[] = []
  const keys: string[] = []
  let conflict = true
  const remote = {
    settings: { mutate: async (...args: unknown[]) => {
      updates.push(args)
      return conflict ? { ok: false, error: { message: 'conflict' } } : { ok: true, value: namespace() }
    } },
    credentials: { set: async (key: string) => { keys.push(key); throw new Error('unavailable') } },
  } as unknown as ModelRemote
  const patch = { displayName: 'Edited' }
  await assert.rejects(commitProfile(remote, profile('custom'), patch, 'fixture'))
  assert.equal(keys.length, 0)
  conflict = false
  assert.equal(await commitProfile(remote, profile('custom'), patch, 'fixture'), false)
  assert.deepEqual(keys, ['EXISTING'])
  const expected = [piNamespace, [{ op: 'set', path: ['providers', 'custom', 'displayName'], value: 'Edited' }], 12]
  assert.deepEqual(updates, [expected, expected])
  await assert.rejects(removeProfile(remote, profile(codexId)))
  await removeProfile(remote, profile('custom'))
  assert.deepEqual(updates.slice(2), [[piNamespace, [{ op: 'unset', path: ['providers', 'custom'] }], 12]])
})
