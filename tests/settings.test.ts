import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { section, activeMedia, mediaAdmitted } from '../packages/core/catalog.ts'
import { readSettings, setContextWindow, setModel, setModels, setProviderOrder, type Remote } from '../packages/harness/settings.ts'

function profile(mutate: Remote['settings']['mutate'], writable = true) {
  const view: SettingsNamespaceView = {
    ns: section, applies: 'live', autoGenerate: false, schema: {}, revision: 7, secrets: [],
    value: { models: { 'test/other': false } }, base: { models: {} },
  }
  const remote: Remote = {
    settings: {
      describe: async () => ({ ok: true, value: { namespaces: [view], writable, hasDocument: true } }),
      mutate,
    },
    $on: () => () => {},
  }
  return { remote, view }
}

test('only the edited key is submitted with its revision, returning to default removes the override', async () => {
  const changes: SettingsPathOpView[] = []
  const { remote, view } = profile(async (ns, ops, revision) => {
    assert.equal(ns, section)
    assert.equal(revision, view.revision)
    changes.push(...ops)
    return { ok: true, value: view }
  })
  const current = await readSettings(remote)
  await setModel(remote, current, 'test/demo', false)
  await setModel(remote, current, 'test/other', true)
  assert.deepEqual(changes, [
    { op: 'set', path: ['models', 'test/demo'], value: false },
    { op: 'unset', path: ['models', 'test/other'] },
  ])
})

test('provider order uses the live namespace revision and does not retry a conflict', async () => {
  let calls = 0
  const { remote, view } = profile(async (ns, ops, revision) => {
    calls++
    assert.equal(ns, section)
    assert.equal(revision, view.revision)
    assert.deepEqual(ops, [{ op: 'set', path: ['providerOrder'], value: ['b', 'a'] }])
    if (calls > 1) return { ok: false, error: { code: 'conflict', message: 'conflict' } }
    view.value = { models: {}, providerOrder: ['b', 'a'] }
    return { ok: true, value: view }
  })
  const original = await readSettings(remote)
  assert.deepEqual(original.providerOrder, [])
  await setProviderOrder(remote, original, ['b', 'a'])
  assert.deepEqual((await readSettings(remote)).providerOrder, ['b', 'a'])
  await assert.rejects(setProviderOrder(remote, { ...original, writable: false }, ['b', 'a']))
  await assert.rejects(setProviderOrder(remote, original, ['b', 'a']))
  assert.equal(calls, 2)
  view.value = { models: {}, providerOrder: ['valid', null] }
  await assert.rejects(readSettings(remote))
})

test('restoring the provider order removes only the user override', async () => {
  const { remote, view } = profile(async (ns, ops, revision) => {
    assert.equal(ns, section)
    assert.equal(revision, view.revision)
    assert.deepEqual(ops, [{ op: 'unset', path: ['providerOrder'] }])
    return { ok: true, value: view }
  })
  view.value = { models: {}, providerOrder: ['b', 'a'] }
  await setProviderOrder(remote, await readSettings(remote))
})

test('bulk selection deduplicates scoped keys and commits only changes in one revision', async () => {
  let writes = 0
  const { remote, view } = profile(async (ns, ops, revision) => {
    writes++
    assert.equal(ns, section)
    assert.equal(revision, view.revision)
    assert.deepEqual(ops, [
      { op: 'unset', path: ['models', 'test/other'] },
      { op: 'set', path: ['models', 'secondary/other'], value: true },
    ])
    return { ok: true, value: view }
  })
  view.base = { models: { 'secondary/other': false } }
  view.value = { models: { 'test/other': false, 'secondary/other': false, 'third/other': false } }
  const current = await readSettings(remote)
  await setModels(remote, current, ['test/demo', 'test/other', 'secondary/other', 'test/other'], true)
  await setModels(remote, current, ['test/demo'], true)
  await setModels(remote, current, [], false)
  assert.equal(writes, 1)
})

test('media is opt-in, scoped to a single model and separate from chat preferences', async () => {
  const changes: SettingsPathOpView[] = []
  const { remote, view } = profile(async (ns, ops, revision) => {
    assert.equal(ns, section)
    assert.equal(revision, view.revision)
    changes.push(...ops)
    return { ok: true, value: view }
  })
  const key = 'openai/images/gpt-image-test'
  view.value = { models: {}, mediaEntries: { [key]: true } }
  const current = await readSettings(remote)
  assert.deepEqual(current.media, {})
  await setModel(remote, current, key, true, 'mediaModels')
  view.value = { models: {}, mediaEntries: { [key]: true }, mediaModels: { [key]: true } }
  await setModel(remote, await readSettings(remote), key, false, 'mediaModels')
  view.base = { models: {}, mediaModels: { [key]: true } }
  await setModel(remote, await readSettings(remote), key, false, 'mediaModels')
  assert.deepEqual(changes, [
    { op: 'set', path: ['mediaModels', key], value: true },
    { op: 'unset', path: ['mediaModels', key] },
    { op: 'set', path: ['mediaModels', key], value: false },
  ])
  view.value = { models: {}, mediaModels: { [key]: 'true' } }
  await assert.rejects(readSettings(remote))
})

test('media entry admission precedes activation and suspends existing extensions without losing settings', async () => {
  const changes: SettingsPathOpView[] = []
  const { remote, view } = profile(async (_, ops) => {
    changes.push(...ops)
    return { ok: true, value: view }
  })
  const key = 'openai/media/transcribe/speech'
  const current = await readSettings(remote)
  assert.equal(mediaAdmitted(current.mediaEntries, current.media, key), false)
  await assert.rejects(setModel(remote, current, key, true, 'mediaModels'))
  await setModel(remote, current, key, true, 'mediaEntries')
  assert.deepEqual(changes.splice(0), [{ op: 'set', path: ['mediaEntries', key], value: true }])
  assert.deepEqual(activeMedia({ [key]: true }, {}), {})
  await setModel(remote, { ...current, mediaEntries: { [key]: true } }, key, false, 'mediaEntries')
  assert.deepEqual(changes.splice(0), [{ op: 'unset', path: ['mediaEntries', key] }])
  const mediaModels = { [key]: true }
  view.value = { models: {}, mediaModels }
  const legacy = await readSettings(remote)
  assert.deepEqual(activeMedia(legacy.mediaEntries, legacy.media), mediaModels)
  await setModel(remote, legacy, key, false, 'mediaEntries')
  assert.deepEqual(changes.splice(0), [{ op: 'set', path: ['mediaEntries', key], value: false }])
  assert.deepEqual(activeMedia({ [key]: false }, mediaModels), {})
  await setModel(remote, legacy, key, false, 'mediaModels')
  assert.deepEqual(changes.splice(0), [
    { op: 'set', path: ['mediaEntries', key], value: true },
    { op: 'unset', path: ['mediaModels', key] },
  ])
  view.value = { models: {}, mediaEntries: { [key]: 'true' } }
  await assert.rejects(readSettings(remote))
})

test('bulk media edits keep default-off semantics and commit distinct changes in one revision', async () => {
  let writes = 0
  const { remote, view } = profile(async (ns, changes, revision) => {
    assert.equal(ns, section)
    assert.equal(revision, view.revision)
    writes++
    assert.deepEqual(changes, [
      { op: 'set', path: ['mediaModels', 'a/image'], value: true },
      { op: 'unset', path: ['mediaModels', 'b/image'] },
    ])
    return { ok: true, value: view }
  })
  view.value = { models: {}, mediaEntries: { 'a/image': true, 'b/image': true }, mediaModels: { 'b/image': false, 'c/image': true } }
  view.base = { models: {}, mediaModels: { 'b/image': true } }
  const current = await readSettings(remote)
  await setModels(remote, current, ['a/image', 'b/image', 'a/image', 'c/image'], true, 'mediaModels')
  await setModels(remote, current, ['a/image', 'b/image'], false, 'mediaModels')
  await setModels(remote, current, [], true, 'mediaModels')
  await assert.rejects(setModels(remote, { ...current, writable: false }, ['a/image'], true, 'mediaModels'))
  assert.equal(writes, 1)
})

test('revision conflicts never retry an old write', async () => {
  let writes = 0
  const { remote } = profile(async () => {
    writes++
    return { ok: false, error: { code: 'settings/conflict', message: 'conflict' } }
  })
  await assert.rejects(setModel(remote, await readSettings(remote), 'test/demo', false))
  assert.equal(writes, 1)
})

test('malformed or read-only preferences never silently enable models or persist changes', async () => {
  let writes = 0
  const { remote, view } = profile(async () => { writes++; throw new Error() }, false)
  await assert.rejects(setModel(remote, await readSettings(remote), 'test/demo', false))
  assert.equal(writes, 0)
  view.value = { models: { 'test/demo': 'false' } }
  await assert.rejects(readSettings(remote))
})

test('window changes use a single model path, obey plan limits and remove only their own override', async () => {
  const changes: SettingsPathOpView[] = []
  const { remote, view } = profile(async (ns, ops, revision) => {
    assert.equal(ns, section)
    assert.equal(revision, view.revision)
    changes.push(...ops)
    return { ok: true, value: view }
  })
  const bounds = { recommended: 272000, maximum: 872000 }
  const key = 'openvulcan-chatgpt/model'
  const current = await readSettings(remote)
  assert.deepEqual(current.windows, {})
  await setContextWindow(remote, current, key, bounds, 375000)
  await setContextWindow(remote, current, key, bounds, 0)
  await assert.rejects(setContextWindow(remote, current, key, bounds, 1000000))
  await assert.rejects(setContextWindow(remote, current, key, bounds, -1))
  await assert.rejects(setContextWindow(remote, { ...current, writable: false }, key, bounds, 500000))
  assert.deepEqual(changes, [
    { op: 'set', path: ['contextWindows', key], value: 375000 },
    { op: 'unset', path: ['contextWindows', key] },
  ])
  view.value = { models: {}, contextWindows: { [key]: '375000' } }
  await assert.rejects(readSettings(remote))
})

test('auto explicitly shadows an inherited window and stale settings are not retried', async () => {
  let calls = 0
  const key = 'openvulcan-chatgpt/model'
  const { remote, view } = profile(async (_, ops) => {
    calls++
    assert.deepEqual(ops, [{ op: 'set', path: ['contextWindows', key], value: 0 }])
    return { ok: false, error: { code: 'settings/conflict', message: 'conflict' } }
  })
  view.base = { models: {}, contextWindows: { [key]: 375000 } }
  await assert.rejects(setContextWindow(remote, await readSettings(remote), key, { recommended: 500000 }, 0), /conflict/)
  assert.equal(calls, 1)
})
