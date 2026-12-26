import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { section } from '../packages/core/catalog.ts'
import { readSettings, setModel, type Remote } from '../packages/harness/settings.ts'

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
