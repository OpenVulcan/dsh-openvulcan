import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { section } from '../packages/core/catalog.ts'
import { readSettings, selectMedia, setContextWindow, setModel, setModels, setProviderOrder, type Remote } from '../packages/harness/settings.ts'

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

test('only the new media preference is read, without persisting or reviving legacy model switches', async () => {
  const { view, remote } = profile(async () => { throw new Error('Unexpected settings write.') })
  const key = 'example/media/vision/one'
  view.value = { models: {}, mediaEntries: { [key]: false }, mediaModels: { [key]: false } }
  assert.deepEqual((await readSettings(remote)).mediaPreferences, {})
  view.value = { ...view.value, mediaPreferences: { vision: key } }
  assert.deepEqual((await readSettings(remote)).mediaPreferences, { vision: key })
  view.value = { models: {}, mediaPreferences: { vision: false } }
  await assert.rejects(readSettings(remote))
})

test('one revision changes both the media default and its selection without rewriting siblings', async () => {
  const batches: SettingsPathOpView[][] = []
  const { remote, view } = profile(async (ns, ops, revision) => {
    assert.equal(ns, section)
    assert.equal(revision, view.revision)
    batches.push(ops)
    return { ok: true, value: view }
  })
  const key = 'provider/media/audio_read/chat'
  view.value = { models: {}, mediaExcluded: { [key]: true, other: true } }
  await selectMedia(remote, await readSettings(remote), 'audio_read', key, 'default')
  view.value = { models: {}, mediaPreferences: { audio_read: key } }
  await selectMedia(remote, await readSettings(remote), 'audio_read', key, 'exclude')
  assert.deepEqual(batches, [
    [{ op: 'set', path: ['mediaExcluded', key], value: false }, { op: 'set', path: ['mediaPreferences', 'audio_read'], value: key }],
    [{ op: 'set', path: ['mediaExcluded', key], value: true }, { op: 'unset', path: ['mediaPreferences', 'audio_read'] }],
  ])
})

test('a cleared inherited media default stays cleared and restoring it removes the override', async () => {
  const batches: SettingsPathOpView[][] = []
  const { remote, view } = profile(async (_ns, ops) => {
    batches.push(ops)
    return { ok: true, value: view }
  })
  const key = 'plan/media/video_gen/video'
  view.base = view.value = { models: {}, mediaPreferences: { video_gen: key } }
  await selectMedia(remote, await readSettings(remote), 'video_gen', '', 'default')
  view.value = { models: {}, mediaPreferences: { video_gen: '' } }
  await selectMedia(remote, await readSettings(remote), 'video_gen', key, 'default')
  assert.deepEqual(batches, [
    [{ op: 'set', path: ['mediaPreferences', 'video_gen'], value: '' }],
    [{ op: 'set', path: ['mediaExcluded', key], value: false }, { op: 'unset', path: ['mediaPreferences', 'video_gen'] }],
  ])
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
