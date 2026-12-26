import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Context } from '@deepseek-ai/cordis'
import { CompactionId, compactCheckpointSource } from '@deepseek-ai/dsh-compaction'
import { BlockAssembler, createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, MessageSource, StreamChunk } from '@deepseek-ai/dsh-llm/types'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-subagent'
import { CompactCapture, management, prepareHistory } from '../packages/provider-chatgpt/checkpoint.ts'
import { publishInline } from '../packages/provider-chatgpt/inline.ts'
import { TurnState } from '../packages/provider-chatgpt/adapter.ts'
import { planId } from '../packages/provider-chatgpt/contracts.ts'

const model = 'gpt-6.3-astra'
const id = CompactionId('transaction')
const account = 'owner'
const saved = { type: 'compaction', id: 'cmp_current', encrypted_content: 'opaque' }
const reply = { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'summary' }] }
const completed = (output: unknown[]) => ({ type: 'response.completed', response: { output } })
const text = (text: string) => [{ type: 'text' as const, text }]
const user = (label: string, source: MessageSource = { kind: 'user' }) =>
  createUserMessage({ content: text(label), source })
const relayFromChild = (label: string) =>
  user(label, { kind: 'agent-message', form: 'relay', senderSessionId: SessionId('child') })
const childFinished = () => user('child finished', {
  kind: 'subagent-settled', form: 'notice', summary: 'done', senderSessionId: SessionId('child'),
})
const checkpoint = user('portable summary', compactCheckpointSource(id))
const sessionId = SessionId('test')
const request = (messages: GenerateOptions['messages']) => ({ provider: planId, model, sessionId, messages })
const wire = (label: string) => ({ role: 'user', content: [{ type: 'input_text', text: label }] })

test('normal calls use the selected window, retaining headroom and avoiding immediate recompression', () => {
  for (const size of [272000, 375000, 500000, 872000]) {
    const threshold = (prior = 0, limit = 0) => management(size, undefined, limit, prior)[0]!.compact_threshold
    assert(threshold() > 0 && threshold() < Math.min(size * 0.9, size - 32768))
    assert(threshold(threshold()) > threshold())
    assert(threshold(size) < Math.min(size * 0.9, size - 32768))
    assert.equal(threshold(0, size * 2), threshold())
    assert(threshold(44000, 32000) > 44000)
    assert(management(size, 'compaction', 32000, 44000)[0]!.compact_threshold < threshold(0, 32000))
  }
})

async function inlineAnswer(input: ReturnType<typeof request>, output: unknown[]) {
  const history = await prepareHistory(host([]), input, account)
  const capture = history.inline!
  capture.observe({ type: 'response.completed', response: { output, usage: { input_tokens: 44000 } } })
  const stream = async function* (): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: 'stop' }, replayState: { response: { kind: 'pi-ai' }, blocks: [{ type: 'text' }] } }
  }
  const end = (await Array.fromAsync(capture.record(stream(), account, input))).at(-1)
  assert(end?.type === 'finish' && end.replayState)
  return createAssistantMessage({ content: text('assistant text'), source: { provider: planId, model, replayState: end.replayState } })
}

test('inline checkpoints survive serialization, preserve tool/relay order and carry same-turn routing only', async () => {
  const first = user('start')
  const input = request([first])
  const call = { type: 'function_call', call_id: 'c', name: 'read', arguments: '{}' }
  const suffix = [saved, { type: 'configuration_update', reasoning: { effort: 'high' } }, call]
  const answer = await inlineAnswer(input, [reply, { ...saved, id: 'old' }, ...suffix])
  const state = (answer.source.replayState as { response: { openvulcanCompaction: { id: string } } }).response.openvulcanCompaction
  const cp = user('excerpt', compactCheckpointSource(CompactionId(state.id)))
  const child = relayFromChild('child result')
  const resumed = request(JSON.parse(JSON.stringify([cp, answer, child])))
  const history = await prepareHistory(host([]), resumed, account)
  const marker = history.messages[0]!.content[0]
  const end = history.messages[1]!.content.at(-1)
  assert(marker?.type === 'text' && end?.type === 'text')
  const result = { type: 'function_call_output', call_id: 'c', output: 'ok' }
  const tail = [result, wire('child result')]
  const original = [wire(marker.text), reply, call, { ...reply, content: [{ type: 'output_text', text: end.text }] }, ...tail]
  assert.deepEqual(history.restore(original), [...suffix, ...tail])
  assert.throws(() => history.restore([wire(marker.text), result]))
  assert.equal(history.priorInput, 44000)
  const turns = new TurnState()
  const prior = turns.begin(input, 1, first.id)!
  prior.value = 'prior'
  assert.equal(turns.begin(resumed, 1, history.user)?.value, 'prior')
  const fresh = await prepareHistory(host([]), request([...resumed.messages, user('next')]), account)
  assert.equal(turns.begin(resumed, 1, fresh.user)?.value, undefined)
  const foreign = await prepareHistory(host([]), resumed, 'someone else')
  assert.deepEqual(foreign.restore([wire('excerpt')]), [wire('excerpt')])
  const separate = await prepareHistory(host([]), { ...resumed, provider: 'ov-account-test' }, account)
  assert.deepEqual(separate.restore([wire('excerpt')]), [wire('excerpt')])
})

test('inline replacement prices only the submitted prefix once, even when a relay or new user input follows', async () => {
  const prompt = user('original')
  const assistant = await inlineAnswer(request([prompt]), [saved, reply])
  const relay = relayFromChild('later')
  const messages = [prompt, assistant, relay, user('new')]
  const events = messages.map((m, seq) => ({ seq, type: m.role + '/message', data: { message: m } }))
  const emitted: Array<{ type: string; data: unknown }> = []
  const session = {
    surface: { nodes: events.map(e => e.seq), replaceGeneration: 0 },
    deriveMessages: () => messages, eventAt: (seq: number) => events[seq],
    append(type: string, data: unknown) {
      emitted.push({ type, data })
      if (type === 'user/message') messages[0] = data as ReturnType<typeof user>
      return { seq: events.length + emitted.length }
    },
  } as unknown as Parameters<typeof publishInline>[0]
  const meter = { measure: () => ({ nodes: events.map(({ seq }) => ({ seq, heuristicTokens: 140, tokens: 803 })) }) } as unknown as Parameters<typeof publishInline>[1]
  const publish = (subject = account) => publishInline(session, meter, subject, 2)
  publish('another account')
  messages[0] = user('edited')
  publish()
  assert.equal(emitted.length, 0)
  messages[0] = prompt
  publish()
  publish()
  assert.deepEqual(emitted.map(e => e.type), ['compaction/start', 'compaction/summary', 'user/message', 'compaction/end'])
  const summary = emitted.find(e => e.type === 'compaction/summary')!.data
  assert(summary && typeof summary === 'object')
  assert('shadowedSeqs' in summary && 'shadowedTokenCount' in summary)
  assert.deepEqual(summary.shadowedSeqs, [0])
  assert.equal(summary.shadowedTokenCount, 140)
  assert(!('usage' in summary) && !('llmStreamCall' in summary) && !JSON.stringify(summary).includes('opaque'))
  assert.equal(messages.at(-2), relay)
})

test('inline replay is absent on incomplete attempts, cancelled work and unrelated auxiliary calls', async () => {
  const input = request([user('request')])
  const plan = await prepareHistory(host([]), input, account)
  assert(plan.inline)
  const finish = async function* (truncated = false): AsyncGenerator<StreamChunk> {
    yield { type: 'finish', reason: { kind: truncated ? 'max-tokens' : 'stop' }, replayState: { response: { kind: 'pi-ai' } } }
  }
  const collect = (truncated = false, signal?: AbortSignal) =>
    Array.fromAsync(plan.inline!.record(finish(truncated), account, { ...input, signal }))
  plan.inline.observe({ type: 'response.output_item.done', item: saved })
  assert(!JSON.stringify(await collect()).includes('opaque'))
  plan.inline.observe(completed([saved]))
  assert(!JSON.stringify(await collect(true)).includes('opaque'))
  await assert.rejects(collect(false, AbortSignal.abort()))
  plan.inline.observe({ type: 'response.created' })
  assert(!JSON.stringify(await collect()).includes('opaque'))
  assert.equal((await prepareHistory(host([]), { ...input, purpose: 'title' }, account)).inline, undefined)
  assert.equal((await prepareHistory(host([]), { ...input, sessionId: undefined }, account)).inline, undefined)
})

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

test('relay, settlement and request-only input preserve the current user turn', async () => {
  const first = user('start')
  const messages: GenerateOptions['messages'] = [
    first, relayFromChild('child result'), childFinished(), { role: 'user', content: text('request-only') },
  ]
  const history = await prepareHistory(host([]), request(messages), account)
  assert.equal(history.user, first.id)
  assert.deepEqual(history.messages, messages)
})

test('only the most recent compacted window replaces a typed node after restart, preserving interleaved returns', async () => {
  const output = await recordCheckpoint([{ ...saved, id: 'cmp_old' }, reply, saved, reply])
  assert.deepEqual(output.filter(b => b.type === 'text'), text('portable summary'))
  const ctx = host(JSON.parse(JSON.stringify(output)))
  const human = user('new message')
  const child = relayFromChild('child result')
  const settled = childFinished()
  const prompt = request([checkpoint, child, settled, human])
  const history = await prepareHistory(ctx, prompt, account)
  assert(!history.capture)
  assert.deepEqual(history.messages.slice(1), [child, settled, human])
  assert.equal(history.user, human.id)
  const marker = history.messages[0]?.content[0]
  assert(marker?.type === 'text')
  const before = { role: 'developer', content: 'system' }
  const tail = [wire('child result'), wire('child finished'), wire('new message'), { type: 'function_call', call_id: 'a' },
    { type: 'function_call_output', call_id: 'a', output: 'done' }]
  const items = [before, wire(marker.text), ...tail]
  assert.deepEqual(history.restore(items), [before, saved, reply, ...tail])
  assert.deepEqual(history.restore(items), [before, saved, reply, ...tail])
  const alternate = await prepareHistory(ctx, { ...prompt, provider: 'ov-account-test' }, account)
  assert.deepEqual(alternate.restore([wire('portable summary')]), [wire('portable summary')])
  const again = await prepareHistory(ctx, prompt, account)
  assert.notEqual(again.messages[0]?.content[0], checkpoint.content[0])
  assert.throws(() => history.restore(tail))
  assert.deepEqual(prompt.messages, [checkpoint, child, settled, human])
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
