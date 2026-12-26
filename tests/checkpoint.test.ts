import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { BlockAssembler, createUserMessage, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { CompactCapture, prepareHistory } from '../packages/provider-chatgpt/checkpoint.ts'
import { planId } from '../packages/provider-chatgpt/contracts.ts'

const model = 'gpt-6.3-astra'
const id = 'transaction'
const account = 'owner'
const saved = { type: 'compaction', id: 'cmp_current', encrypted_content: 'opaque' }
const reply = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'summary' }] }
const completed = (output: unknown[]) => ({ type: 'response.completed', response: { output } })
const text = (text: string) => [{ type: 'text' as const, text }]
const user = (label: string, source: unknown = { kind: 'user' }) =>
  createUserMessage({ content: text(label), source: source as { kind: 'user' } })
const checkpoint = user('portable summary', { kind: 'compact-checkpoint', compactionId: id })
const sessionId = 'test' as GenerateOptions['sessionId']
const request = (messages: GenerateOptions['messages']) => ({ provider: planId, model, sessionId, messages })
const wire = (label: string) => ({ role: 'user', content: [{ type: 'input_text', text: label }] })

async function* chunks(stop: 'stop' | 'max-tokens' = 'stop'): AsyncGenerator<StreamChunk> {
  yield { type: 'block-start', index: 3, blockType: 'text' }
  yield { type: 'block-end', index: 3, block: { type: 'text', text: 'portable summary' } }
  yield { type: 'usage', usage: { inputTokens: 20, cacheReadTokens: 5, outputTokens: 6 } }
  yield { type: 'finish', reason: { kind: stop } }
}

async function recordCheckpoint(output: unknown[], stop?: 'stop' | 'max-tokens') {
  const capture = new CompactCapture()
  capture.observe(completed(output))
  const assembler = new BlockAssembler()
  for await (const chunk of capture.record(chunks(stop), account, new AbortController().signal)) assembler.push(chunk)
  assert.equal(assembler.usage?.cacheReadTokens, 5)
  assert.equal(assembler.finish.kind, stop ?? 'stop')
  return assembler.blocks()
}

function host(rawOutput: unknown[], provider = planId) {
  const events: unknown[] = [{ type: 'compaction/summary', data: { provider, model, compactionId: id, rawOutput } },
    ...Array.from({ length: 70 }, () => ({ type: 'user/message', data: {} })),
    { type: 'compaction/summary', data: { provider, model, compactionId: 'unrelated' } }]
  const session = { seq: events.length, readEvents: async (a: number, b: number) => events.slice(a, b) }
  return { get: () => ({ get: () => session }) } as unknown as Context
}

test('only the most recent compacted window replaces a typed node after restart, preserving interleaved returns', async () => {
  const output = await recordCheckpoint([{ ...saved, id: 'cmp_old' }, reply, saved, reply])
  assert.deepEqual(output.filter(b => b.type === 'text'), text('portable summary'))
  const ctx = host(JSON.parse(JSON.stringify(output)))
  const human = user('new message')
  const child = user('child result', { kind: 'agent-message', form: 'relay', senderSessionId: 'child' })
  const prompt = request([checkpoint, child, human])
  const history = await prepareHistory(ctx, prompt, account)
  assert(!history.capture)
  assert.deepEqual(history.messages.slice(1), [child, human])
  const marker = history.messages[0]?.content[0]
  assert(marker?.type === 'text')
  const before = { role: 'developer', content: 'system' }
  const tail = [wire('child result'), wire('new message'), { type: 'function_call', call_id: 'a' },
    { type: 'function_call_output', call_id: 'a', output: 'done' }]
  const items = [before, wire(marker.text), ...tail]
  assert.deepEqual(history.restore(items), [before, saved, reply, ...tail])
  assert.deepEqual(history.restore(items), [before, saved, reply, ...tail])
  assert.throws(() => history.restore(tail))
  assert.deepEqual(prompt.messages, [checkpoint, child, human])
})

test('subsequent compaction can replay a final compaction item without repeating an older answer', async () => {
  const ctx = host(await recordCheckpoint([saved, reply, { ...saved, id: 'cmp_last' }]))
  const history = await prepareHistory(ctx, { ...request([checkpoint]), purpose: 'compaction' }, account)
  assert(history.capture)
  const marker = history.messages[0]?.content[0]
  assert(marker?.type === 'text')
  assert.deepEqual(history.restore([wire(marker.text)]), [{ ...saved, id: 'cmp_last' }])
})

test('unrelated accounts, other providers, plain summaries and user-supplied lookalikes stay text-only', async () => {
  const output = await recordCheckpoint([saved, reply])
  const pasted = user(JSON.stringify(output))
  for (const [ctx, who] of [[host(output), 'different'], [host(output, 'other'), account], [host([]), account]] as const) {
    const input = request([checkpoint, pasted])
    const history = await prepareHistory(ctx, input, who)
    assert.deepEqual(history.messages, input.messages)
  }
  const human = await prepareHistory(host(output), request([pasted]), account)
  assert.deepEqual(human.messages, [pasted])
})

test('cancelled, truncated, incomplete and invalid streams cannot publish an opaque checkpoint', async () => {
  assert.deepEqual(await recordCheckpoint([reply]), text('portable summary'))
  assert.deepEqual(await recordCheckpoint([saved], 'max-tokens'), text('portable summary'))
  const capture = new CompactCapture()
  capture.observe({ type: 'response.output_item.done', item: saved })
  const controller = new AbortController()
  const unconfirmed = await Array.fromAsync(capture.record(chunks(), account, controller.signal))
  assert(!JSON.stringify(unconfirmed).includes('opaque'))
  assert.throws(() => capture.observe(completed([{ type: 'compaction', encrypted_content: '' }])))
  assert.throws(() => capture.observe(completed([saved, { type: 'function_call' }])))
  capture.observe(completed([saved]))
  controller.abort()
  await assert.rejects(Array.fromAsync(capture.record(chunks(), account, controller.signal)))
})
