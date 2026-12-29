import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hasStatus, library } from '../packages/skills/library.ts'
import type { OfficialSkill, Skill } from '../packages/skills/contracts.ts'

test('skill manager joins official and installed rows and keeps installation independent from enablement', () => {
  const item = (id: string): OfficialSkill => ({ id, name: id, target: 'test', supported: true, update: false, offline: false })
  const skill = (id: string, enabled: boolean, official: boolean): Skill => ({
    id, name: id, enabled, official, version: '1.0.0', source: '/skill', description: '', tools: [],
  })
  const rows = library({ official: [item('a'), item('b')], skills: [skill('a', false, true), skill('c', true, false)],
    legacy: false, writable: true, settings: { preset: 'host', overrides: {}, automatic: true } })
  assert.equal(rows.length, 3)
  assert.deepEqual(rows.filter(row => hasStatus(row, 'uninstalled')).map(row => row.id), ['b'])
  assert.deepEqual(rows.filter(row => hasStatus(row, 'installed')).map(row => row.id).sort(), ['a', 'c'])
  assert.deepEqual(rows.filter(row => hasStatus(row, 'disabled')).map(row => row.id), ['a'])
  assert.deepEqual(rows.filter(row => hasStatus(row, 'enabled')).map(row => row.id), ['c'])
})
