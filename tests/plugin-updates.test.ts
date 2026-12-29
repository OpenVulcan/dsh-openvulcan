import assert from 'node:assert/strict'
import { test } from 'node:test'
import manifest from '../packages/openvulcan/package.json' with { type: 'json' }
import { updateTarget } from '../packages/openvulcan/src/updates.ts'

const { name, version } = manifest
const primary = { name, version, installed: true, enabled: true, update: 'registry' as const }
const legacy = { ...primary, name: '@openvulcan/' + name }
const state = { status: 'ready', packages: [legacy, primary], versions: {}, update: null }
const release = { version: '99.0.0', bundle: true, prerelease: false }
const checkedAt = 12345
const list = { status: 'listed' as const, installed: version, versions: [release] }
const check = { phase: 'done' as const, checkedAt, list }

test('only the installed registry bundle matching this client owns the update notice', () => {
  assert.equal(updateTarget(state)?.name, name)
  assert.equal(updateTarget({ ...state, packages: [legacy] })?.name, legacy.name)
  for (const change of [{ installed: false }, { enabled: false }, { version: '0.0.0' },
    { update: undefined }, { update: 'git' as const }, { error: {} }]) {
    assert.equal(updateTarget({ ...state, packages: [{ ...primary, ...change }] }), undefined)
  }
  assert.equal(updateTarget({ ...state, update: { packageName: name, phase: 'running' } }), undefined)
  assert.equal(updateTarget({ ...state, versions: { [name]: { phase: 'checking' } } }), undefined)
})

test('only offer the newest compatible stable DSH bundle and expire stale results', () => {
  const ignored = [{ ...release, version: '99.0.4', incompatible: {} }, { ...release, version: '99.0.3', deprecated: 'retired' },
    { ...release, version: '99.0.2-beta', prerelease: true }, { ...release, version: '99.0.1', bundle: false }]
  const target = (entry: typeof list) =>
    updateTarget({ ...state, versions: { [name]: { ...check, list: entry } } })
  assert.equal(target({ ...list, versions: ignored })?.version, undefined)
  const available = target({ ...list, versions: [...ignored, release, { ...release, version: '98.0.0' }] })
  assert.equal(available?.version, release.version)
  assert.equal(available?.due, checkedAt + 86_400_000)
  assert.equal(target({ ...list, installed: '0.0.0' }), undefined)
  const refused = updateTarget({ ...state, versions: { [name]: { ...check, list: { status: 'refused' } } } })
  assert.equal(refused?.version, undefined)
  assert(refused && refused.due > checkedAt && refused.due < available.due)
})
