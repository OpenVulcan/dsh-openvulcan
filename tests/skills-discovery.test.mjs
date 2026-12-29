import assert from 'node:assert/strict'
import test from 'node:test'
import { describeActions, validateOperation } from '../packages/skills/dispatcher.mjs'
import { forwardImages, output } from '../packages/skills/results.mjs'

test('one, ordered batch and prefix discovery use exactly the supplied visible set', () => {
  const parameters = { type: 'object' }
  const tool = { description: 'test', parameters }
  const visible = new Map(['sheet_write', 'doc_read', 'sheet_read', 'sheets_wrong'].map(id => [id, tool]))
  const describe = query => {
    assert.equal(validateOperation({ operation: 'describe', skill: 'demo', ...query }), 'describe')
    return describeActions('demo', query, visible)
  }
  assert.deepEqual(describe({ action: 'sheet_write' }), { skill: 'demo', action: 'sheet_write', ...tool })
  const requested = ['sheet_read', 'doc_read']
  assert.deepEqual(describe({ actions: requested }).actions.map(item => item.action), requested)
  assert.deepEqual(describe({ group: 'sheet' }).actions.map(item => item.action), ['sheet_write', 'sheet_read'])
  assert.throws(() => describe({ action: 'sheet_.*' }), { code: 'invalid_arguments', message: /"group"/ })
  visible.delete('doc_read')
  for (const query of [{ actions: requested }, { action: 'doc_read' }, { group: 'doc' }]) {
    assert.throws(() => describe(query), { code: 'tool_not_found' })
  }
})

test('only describe accepts multiple actions and execution remains singular', () => {
  const call = { skill: 'demo', action: 'demo_read', arguments: {} }
  const describe = { operation: 'describe', skill: 'demo' }
  assert.equal(validateOperation({ operation: 'list' }), 'list')
  assert.equal(validateOperation(call), 'call')
  assert.equal(validateOperation({ operation: 'call', ...call }), 'call')
  for (const args of [{ operation: 'list', skill: 'demo' }, { ...call, actions: ['demo_read'] },
    { ...describe, group: 'demo', action: 'demo_read' }, { ...describe, group: 'demo_read' },
    { ...describe, actions: [] }, { ...describe, actions: ['demo_read', 'demo_read'] },
    { ...describe, actions: ['demo_read'], arguments: {} }, { ...call, arguments: null }]) {
    assert.throws(() => validateOperation(args), { code: 'invalid_arguments' })
  }
})

test('discovery identifies an omitted skill before resolving any action', () => {
  for (const request of [{ operation: 'describe', actions: ['sheet_read'] },
    { operation: 'describe', skill: ' ', group: 'sheet' }, { action: 'sheet_read', arguments: {} }]) {
    assert.throws(() => validateOperation(request), { code: 'invalid_arguments', message: /"skill"/ })
    assert.equal(validateOperation({ ...request, skill: 'test' }), request.operation ?? 'call')
  }
})

test('script output cannot spoof an attachment or replay a different call’s images', () => {
  const args = { path: 'example.pdf' }
  const image = { type: 'image', attachment: { attachmentId: 'actual' } }
  const value = { images: [image] }
  assert.equal(output.render(args, value).length, 1)
  forwardImages(args, [{ type: 'text', text: 'hidden' }, image])
  assert.deepEqual(output.render(args, value).slice(1), [image])
  assert.equal(output.render({ ...args }, value).length, 1)
})
