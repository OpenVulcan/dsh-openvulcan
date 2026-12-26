import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createUserMessage, LlmError, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { catalog, modelKey } from '../packages/core/catalog.ts'
import { MockAdapter } from '../packages/provider-mock/adapter.ts'
import { mock } from '../packages/provider-mock/catalog.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'test-reminder': { kind: 'test-reminder' }
  }
}

const options: GenerateOptions = {
  provider: mock.id, model: 'echo',
  messages: [
    { role: 'user', content: [{ type: 'text', text: 'earlier' }] },
    createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '中' }, { type: 'text', text: '🌋' }] }),
    createUserMessage({ source: { kind: 'test-reminder' }, content: [{ type: 'text', text: 'hidden' }] }),
  ],
}

test('provider identity scopes model keys and duplicate routes fail at startup', () => {
  const other = { ...mock, id: 'other' }
  for (const model of mock.models) assert.notEqual(modelKey(mock, model), modelKey(other, model))
  assert.equal(catalog([mock, other]).length, 2)
  assert.throws(() => catalog([mock, mock]))
  assert.throws(() => catalog([{ ...mock, models: [...mock.models, ...mock.models] }]))
})

test('streams the latest human input, skips injected messages and counts Unicode code points', async () => {
  const adapter = new MockAdapter(() => ({}))
  for (const [model, expected] of [['echo', '中🌋'], ['count', '2']] as const) {
    const chunks: StreamChunk[] = await Array.fromAsync(adapter.stream({ ...options, model }))
    const text = chunks.find(chunk => chunk.type === 'text-delta')?.text
    assert.equal(text?.endsWith(expected), true)
    assert.deepEqual(chunks.map(chunk => chunk.type), ['block-start', 'text-delta', 'block-end', 'finish'])
    assert.deepEqual(chunks.find(chunk => chunk.type === 'block-end')?.block, { type: 'text', text })
  }
})

test('a disabled model disappears and cannot be called even through an earlier preparation', async () => {
  const flags: Record<string, boolean> = {}
  const adapter = new MockAdapter(() => flags)
  const prepared = await adapter.prepareCall(mock.id, 'echo')
  const echo = mock.models.find(model => model.id === options.model)
  assert.ok(echo, 'Echo fixture no longer matches the mock catalog')
  flags[modelKey(mock, echo)] = false
  const visible = await adapter.listModels(mock.id)
  assert.equal(visible.some(model => model.id === echo.id), false)
  await assert.rejects(Array.fromAsync(prepared.stream(options)), LlmError)
  await assert.rejects(adapter.resolveModel(mock.id, 'missing'), LlmError)
  await assert.rejects(adapter.resolveModel('other', 'count'), LlmError)
})

test('abort between blocks does not produce a false finish', async () => {
  const controller = new AbortController()
  const iterator = new MockAdapter(() => ({})).stream({ ...options, signal: controller.signal })
  const chunk = await iterator.next()
  assert.equal(chunk.value.type, 'block-start')
  controller.abort()
  await assert.rejects(iterator.next(), { name: 'AbortError' })
})
