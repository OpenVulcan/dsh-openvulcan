import type { Context } from '@deepseek-ai/cordis'
import { installPressure } from '../packages/harness/pressure.ts'
import { planId } from '../packages/provider-chatgpt/contracts.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { afterCompression, currentThreshold, defaultThreshold, fits, formatNode, hostPressure, nodesFor, parseNode, quickNodes, serviceFor } from '../packages/core/thresholds.ts'

test('automatic feedback reserves headroom for a large surviving tail without ratcheting or carrying a resized window', () => {
  const window = 500_000
  const base = hostPressure(window)
  const strong = { provider: 'a', model: 'm', window, before: base, after: 50_000 }
  const weak = { ...strong, after: 300_000 }
  const next = afterCompression(base, window, weak)
  assert(next < afterCompression(base, window, strong))
  assert(next > weak.after)
  assert.equal(afterCompression(base, window, { ...strong, after: base - 1 }), base)
  assert.equal(afterCompression(base, window, { ...strong, after: NaN }), base)
  assert.equal(afterCompression(base, window, { ...strong, window: window / 2 }), base)
})

test('new profiles start at 200K and saved presets stay independent of model limits', () => {
  const defaults = nodesFor({}, 1_000_000)
  assert.equal(Math.min(...defaults), 200_000)
  assert.deepEqual(quickNodes({}, 1_000_000, 0), defaults)
  assert.deepEqual(nodesFor({}, 199_999), [])
  assert.deepEqual(quickNodes({}, 131_072, 0), [])
  const saved = { thresholdNodes: [64_000, 300_000] }
  assert.deepEqual(nodesFor(saved, 500_000), saved.thresholdNodes)
  assert.deepEqual(quickNodes(saved, 131_072, 0), [64_000])
  const custom = { thresholdNodes: [32_000, 64_000, 96_000, 128_000, 129_000, 500_000] }
  assert.deepEqual(quickNodes(custom, 500_000, 0), custom.thresholdNodes)
  assert.deepEqual(quickNodes(custom, 200_000, 128_000), nodesFor(custom, 200_000))
  assert.deepEqual(quickNodes({}, 131_072, 96_000), [96_000])
})

test('quick nodes are bounded by the actual model window and include eligible model defaults', () => {
  const config = { thresholdNodes: [200000, 500000, 373000, 200000, 0, 1.5, NaN] }
  assert.deepEqual(quickNodes(config, 373000, 256000), [200000, 256000, 373000])
  assert.deepEqual(quickNodes(config, 372999, 500000), [200000])
  assert.deepEqual(nodesFor(config, undefined), [])
  assert.equal(fits(500001, 500000), false)
  assert.equal(fits(500000, 500000), true)
  assert(quickNodes({}, 131072, 0).every(n => n <= 131072))
})

test('custom thresholds require an exact positive token count and display decimal K and M values', () => {
  assert.equal(parseNode(' 373k '), 373000)
  assert.equal(parseNode('1M'), 1000000)
  assert.equal(parseNode('123456'), 123456)
  assert.equal(formatNode(1000000, ''), '1M')
  assert.equal(formatNode(373000, ''), '373K')
  for (const value of ['0', '-1', '12.1', '9e2', 'K', '9007199254740992K', '1m k']) assert.equal(parseNode(value), undefined)
})

test('switching to a smaller window invalidates only oversized choices and never edits settings', () => {
  const route = 'plan/model'
  const config = { thresholdDefaults: { [route]: 200000, 'api/model': 128000 },
    thresholdSessions: { first: { route, tokens: 373000 }, second: { route, tokens: 0 } } }
  const before = structuredClone(config)
  assert.equal(currentThreshold(config, 'first', route, 500000), 373000)
  assert.equal(currentThreshold(config, 'second', route, 500000), 0)
  assert.equal(currentThreshold(config, 'third', route, 500000), 200000)
  assert.equal(currentThreshold(config, 'first', 'api/model', 500000), 128000)
  assert.equal(currentThreshold(config, 'first', route, 272000), 200000)
  assert.equal(defaultThreshold(config, route, 131072), 0)
  assert.deepEqual(config, before)
  assert.equal(serviceFor('extra', { accounts: [{ id: 'extra', provider: 'plan', ready: true, label: 'Test', blocked: false }], sources: [] }), 'plan')
})

test('step pressure uses the preset engine once, retaining the unresolved tool step and ignoring ChatGPT', async () => {
  const events = [
    { seq: 10, type: 'user/message', data: { message: { role: 'user' } } },
    { seq: 12, type: 'assistant/message', data: { message: { role: 'assistant', content: [] } } },
    { seq: 15, type: 'user/message', data: { message: { role: 'user' } } },
    { seq: 17, type: 'assistant/message', data: { message: { role: 'assistant', content: [{ type: 'tool-call' }] } } },
    { seq: 19, type: 'tool/result', data: { message: { role: 'tool' } } },
  ]
  const session = {
    header: { agentPreset: 'ordinary' },
    id: 'chat', requestHeader: () => ({}),
    surface: { nodes: events.map(e => e.seq), replaceGeneration: 0 },
    deriveMessages: () => events.map(e => e.data.message),
    eventAt: (seq: number) => events.find(e => e.seq === seq),
  }
  let step!: (event: unknown, next: () => string) => Promise<string>
  const agent = { session }
  const signal = new AbortController().signal
  const regions: number[][] = []
  let threshold = 200000
  let totalTokens = threshold - 1
  const sample = { provider: 'alias', model: 'model', window: 272000, before: 240000, after: 120000 }
  const context = {
    get: (key: string) => {
      assert.equal(key, 'openvulcanBotCompression')
      assert.equal(session.header.agentPreset, 'openvulcan-assistant')
      return () => sample
    },
    inject: (_deps: string[], fn: (child: unknown) => void) => fn(context),
    on: (_event: string, fn: typeof step) => { step = fn },
    openvulcanControl: { thresholdDefaults: { get: () => ({ ['service/model']: threshold, [planId + '/model']: threshold }) },
      thresholdSessions: { get: () => ({}) } },
    llm: { resolveModelInfo: () => ({ context: { contextWindow: 272000 } }) },
    tokenMeter: { measure: () => ({ totalTokens, nodes: events }) },
    agentPresets: { serviceFor: (target: unknown, key: string) => {
      assert.equal(target, agent)
      assert.equal(key, 'compaction')
      return { compactRegion(start: number, end: number, owner: unknown, cancel: AbortSignal) {
        assert.equal(owner, agent)
        assert.equal(cancel, signal)
        regions.push([start, end])
      } }
    } },
    logger: { warn: () => assert.fail('Unexpected compaction failure') },
  }
  installPressure(context as unknown as Context, id => id === 'alias' ? 'service' : id)
  const run = (provider: string) => step({ agent, signal, modelSelection: { provider, model: 'model' } }, () => 'continue')
  assert.equal(await run('alias'), 'continue')
  totalTokens = 210000
  await run(planId)
  threshold = 300000
  await run('alias')
  assert.deepEqual(regions, [])
  threshold = 200000
  await run('alias')
  await run('alias')
  assert.deepEqual(regions, [[10, 12]])
  session.surface.nodes.splice(0, 1, 25)
  events.find(e => e.seq === 10)!.seq = 25
  session.surface.replaceGeneration++
  await run('alias')
  assert.deepEqual(regions, [[10, 12]])
  events.find(e => e.seq === 25)!.seq = 10
  session.surface.nodes.splice(0, 1, 10)
  events.find(e => e.seq === 12)!.seq = 13
  session.surface.nodes.splice(1, 1, 13)
  session.surface.replaceGeneration++
  threshold = 0
  totalTokens = afterCompression(Math.floor(hostPressure(sample.window)), sample.window, sample)
  await run('alias')
  session.header.agentPreset = 'openvulcan-assistant'
  threshold = totalTokens + 1
  await run('alias')
  threshold = 0
  await run(planId)
  assert.equal(regions.length, 1)
  await run('alias')
  assert.deepEqual(regions.at(-1), [10, 13])
})
