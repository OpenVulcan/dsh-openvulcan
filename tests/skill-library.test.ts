import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canPrepare, hasStatus, library } from '../packages/skills/library.ts'
import type { OfficialSkill, Skill } from '../packages/skills/contracts.ts'

test('dependency preparation stays available for the managed part of a mixed skill', () => {
  const tool = (runtime: string, host?: string): Skill['tools'][number] => ({
    id: runtime, name: runtime, description: '', runtime, host, effective: 'explicit', mode: 'default',
  })
  const hosted = tool('python', 'dsh')
  const mixed = { enabled: true, official: false, tools: [hosted, tool('node')] }
  assert.equal(canPrepare(mixed), true)
  assert.equal(canPrepare({ ...mixed, tools: [tool('node', 'dsh'), tool('python')] }), true)
  assert.equal(canPrepare({ ...mixed, enabled: false }), false)
  assert.equal(canPrepare({ ...mixed, tools: [hosted] }), false)
  assert.equal(canPrepare({ ...mixed, tools: [] }), false)
  assert.equal(canPrepare({ ...mixed, official: true }), false)
})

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
