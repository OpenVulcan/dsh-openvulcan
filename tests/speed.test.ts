import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { readTiers, speedPayload, speeds } from '../packages/provider-chatgpt/speed.ts'

test('speed discovery allows announced tiers and recognizes the older Codex Fast flag', () => {
  assert.deepEqual(readTiers({}), [])
  assert.deepEqual(readTiers({ additional_speed_tiers: ['fast'] }), ['priority'])
  assert.deepEqual(readTiers({ service_tiers: [null, {}, { id: 'default' }, { id: 'flex' }, { id: 'fast' }] }), ['fast'])
  assert.deepEqual(readTiers({ service_tiers: [{ id: 'fast' }, { id: 'priority' }, { id: 'ultrafast' }] }),
    ['priority', 'ultrafast'])
})

test('paid speeds are scoped to the signed-in identity and never inherited from a prior session', () => {
  const plan = speeds('first', ['priority'])
  const selected = { owner: plan.owner, tier: 'priority' as const }
  const body = { model: 'test', service_tier: 'ultrafast' }
  assert.deepEqual(speedPayload(body, undefined, plan), { model: 'test' })
  assert.deepEqual(speedPayload(body, selected, speeds('second', ['priority'])), { model: 'test' })
  assert.deepEqual(speedPayload(body, selected, plan), { model: 'test', service_tier: 'priority' })
  assert.throws(() => speedPayload(body, { ...selected, tier: 'ultrafast' }, plan))
})
