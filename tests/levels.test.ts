import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { effortScale, savedLevel, withSwitchLevel } from '../packages/model-manager/levels.ts'
import { en, type Translate } from '../packages/model-manager/locales.ts'

const t: Translate = key => en[key]
const efforts = ['off', 'low', 'high', 'custom'].map(id => ({ id, name: 'Provider ' + id }))

test('reasoning controls follow the model order, default and custom effort names', () => {
  const model = { efforts, defaultEffort: 'high' }
  const scale = effortScale('example', model, 'custom', t)!
  assert.deepEqual(scale.levels.map(l => l.id), efforts.map(l => l.id))
  assert.equal(scale.levels[scale.selected]!.name, efforts.find(l => l.id === 'custom')!.name)
  assert.equal(scale.levels[scale.standard]!.id, model.defaultEffort)
  assert.equal(effortScale('example', model, undefined, t)?.selected, scale.standard)
})

test('an implicit provider default can be restored without inventing a model effort', () => {
  const scale = effortScale('example', { efforts }, 'high', t)!
  assert.equal(scale.levels[scale.standard]!.id, undefined)
  assert.equal(scale.levels[scale.selected]!.id, 'high')
  assert.equal(scale.levels.length, efforts.length + 1)
})

test('DeepSeek follows the host off policy and other providers retain their off option', () => {
  for (const provider of ['deepseek-account', 'deepseek-official']) {
    const visible = (defaultEffort: string) => effortScale(provider, { efforts, defaultEffort }, undefined, t)!
      .levels.some(l => l.id === 'off')
    assert(!visible('high'))
    assert(visible('off'))
  }
  assert(effortScale('other', { efforts, defaultEffort: 'high' }, 'off', t))
})

test('unknown, unavailable and single-choice efforts leave native controls alone', () => {
  assert.equal(effortScale('example', undefined, undefined, t), undefined)
  assert.equal(effortScale('example', { efforts: [] }, undefined, t), undefined)
  assert.equal(effortScale('example', { efforts, defaultEffort: 'legacy' }, 'high', t), undefined)
  assert.equal(effortScale('example', { efforts }, 'legacy', t), undefined)
  const only = efforts.filter(l => l.id === 'high')
  assert.equal(effortScale('example', { efforts: only, defaultEffort: 'high' }, undefined, t), undefined)
})

test('switching to a configured route sends the actual effort without rewriting the directory or the current chat', () => {
  const target = { provider: 'a', model: 'org/model' }
  const other = { ...target, provider: 'b' }
  const reasoning = { efforts }
  const groups = ['a', 'b'].map(id => ({ id, name: id, models: [{ id: target.model, name: 'Model', reasoning }] }))
  const config = { 'a/org/model': 'high' }
  const selected = withSwitchLevel(target, other, groups, config)
  assert.deepEqual(selected, { ...target, reasoningEffort: 'high' })
  assert.equal(withSwitchLevel(other, selected, groups, config), other)
  assert.equal(withSwitchLevel(target, selected, groups, config), target)
  assert.equal(withSwitchLevel(target, null, groups, { 'a/org/model': 'removed' }), target)
  assert.equal(withSwitchLevel(target, null, [], config), target)
  for (const level of ['off', 'low', 'custom']) {
    const explicit = { ...target, reasoningEffort: level }
    assert.equal(withSwitchLevel(explicit, other, groups, config), explicit)
    assert.equal(withSwitchLevel(explicit, selected, groups, config), explicit)
    const scale = effortScale(target.provider, reasoning, level, t, savedLevel(target, reasoning, config))!
    assert.equal(scale.levels[scale.selected]!.id, level)
    assert.equal(scale.levels[scale.standard]!.id, selected.reasoningEffort)
    assert(!scale.levels.some(item => item.id === undefined))
  }
  const old = { ...target, reasoningEffort: 'custom' }
  assert.deepEqual(withSwitchLevel(target, other, groups, undefined, old), old)
  assert.deepEqual(withSwitchLevel(target, other, groups, config, old), selected)
  assert.equal(withSwitchLevel(other, target, groups, undefined, old), other)
  const native = [{ ...groups.find(g => g.id === 'a')!, models: [
    { id: target.model, name: 'Model', reasoning: { efforts, defaultEffort: 'low' } }] }]
  assert.deepEqual(withSwitchLevel({ ...target, reasoningEffort: 'low' }, other, native, config), selected)
  assert.deepEqual(reasoning, { efforts })
})
