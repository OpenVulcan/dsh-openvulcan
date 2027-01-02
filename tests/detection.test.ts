import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate, setTimeout as sleep } from 'node:timers/promises'
import { detectionEntries, routesFor, testModel } from '../packages/detection/client.ts'
import { detectionDirectory } from '../packages/detection/directory.ts'
import { section } from '../packages/core/catalog.ts'
import type { ModelRemote } from '../packages/harness/providers.ts'
import { detectionHandler, runDetection, type DetectionRecorder } from '../packages/detection/host.ts'
import { detectionRecorder } from '../packages/usage/detection.ts'
import { UsageLedger } from '../packages/usage/ledger.ts'
import { defaults, requestsPerModel, samplesOf, validPreferences, type Answer, type Progress } from '../packages/detection/contracts.ts'
import type { Engine } from '../packages/detection/engine.ts'
import { compareRankings, sampleMetrics, totalCost, usageSummary, reportedUsage } from '../packages/detection/metrics.ts'
import type { Group } from '../packages/harness/directory.ts'

const target = { provider: 'account-2', model: 'm', effort: 'high' }
const request = { action: 'start', confirmed: true, ...target, settings: defaults }

function directoryFixture(partial = false) {
  const events = new Map<string, (ns?: string) => void>()
  const reads = { catalog: 0, status: 0, settings: 0, profiles: 0 }
  const catalog = (id: string) => ({ groups: [{ id: 'p', name: 'P', models: [{ id, name: id }] }],
    failures: [], default: { provider: 'p', model: id } })
  const remote = {
    $on(name: string, fn: () => void) { events.set(name, fn); return () => events.delete(name) },
    models: { async catalog() { return { ok: true, value: catalog('remote-' + ++reads.catalog) } } },
    settings: { async describe() {
      reads.settings++
      return { ok: true, value: { namespaces: [{ ns: section, value: { models: {} } }] } }
    } },
    llm: { async listConfigurableProviders() { reads.profiles++; return { ok: true, value: [] } } },
  } as unknown as ModelRemote
  const info = { accounts: [], sources: [] }
  const hooks = { status: async () => info }
  const store = detectionDirectory(remote, () => { reads.status++; return hooks.status() }, () => partial
    ? { ...catalog('local'), failures: [{ id: 'other', name: 'Other', message: 'offline' }] }
    : catalog('local'), async () => new Map([['p/local', ['text', 'image']]]))
  const first = () => store.snapshot().entries?.[0]?.routes[0]?.targets[0]?.model
  return { events, store, info, hooks, reads, first }
}

test('detection opens with host models and shares a pending or ready directory across visits', async t => {
  const { store, hooks, info, first, reads, events } = directoryFixture()
  t.after(store.attach())
  let complete!: (value: typeof info) => void
  hooks.status = () => new Promise(resolve => { complete = resolve })
  const leave = store.subscribe(() => {})
  await setImmediate()
  events.get('settings/document-updated')!('locale')
  assert.deepEqual(store.snapshot().waiting, ['loadAccounts'])
  leave()
  const back = store.subscribe(() => {})
  complete(info)
  await setImmediate()
  back()
  const warm = store.subscribe(() => {})
  assert.equal(first(), 'local')
  assert.equal(store.snapshot().entries?.[0]?.routes[0]?.targets[0]?.vision, true)
  assert.deepEqual(reads, { catalog: 0, settings: 1, status: 1, profiles: 1 })
  warm()
  events.get('settings/document-updated')!('ui-settings-general')
  assert.equal(first(), 'local')
  events.get('credentials/record-updated')!()
  assert.equal(first(), undefined)
  assert.equal(reads.status, 1)
  hooks.status = async () => info
  store.subscribe(() => {})
  await setImmediate()
  assert.equal(first(), 'remote-1')
  store.refresh()
  store.refresh()
  await setImmediate()
  assert.equal(first(), 'remote-2')
  assert.equal(reads.status, 3)
})

test('explicit detection refresh consumes the scheduled read even when accounts are offline', async t => {
  const { store, hooks, reads, events } = directoryFixture()
  t.after(store.attach())
  hooks.status = async () => { throw new Error('offline') }
  const leave = store.subscribe(() => {})
  await setImmediate()
  store.refresh()
  await sleep(120)
  assert.equal(reads.status, 2)
  events.get('llm/models-updated')!()
  leave()
  store.subscribe(() => {})
  await sleep(120)
  assert.equal(reads.status, 3)
})

test('the optional account service can recover after a temporary outage on the next visit', async t => {
  const { store, hooks, info, reads } = directoryFixture()
  t.after(store.attach())
  hooks.status = async () => { throw new Error('Unavailable') }
  const leave = store.subscribe(() => {})
  await setImmediate()
  leave()
  hooks.status = async () => info
  const back = store.subscribe(() => {})
  await setImmediate()
  back()
  store.subscribe(() => {})
  await setImmediate()
  assert.equal(reads.status, 2)
})

test('a changed model directory rejects late replies and does not cache a failed refresh', async t => {
  const { store, events, hooks, info, first } = directoryFixture()
  t.after(store.attach())
  let late!: (value: typeof info) => void
  hooks.status = () => new Promise(resolve => { late = resolve })
  const leave = store.subscribe(() => {})
  leave()
  events.get('llm/models-updated')!()
  hooks.status = async () => info
  store.subscribe(() => {})
  await setImmediate()
  assert.equal(first(), 'remote-1')
  late(info)
  await setImmediate()
  assert.equal(first(), 'remote-1')
  hooks.status = () => { throw new Error('Disconnected') }
  store.refresh()
  await setImmediate()
  assert.equal(store.snapshot().error, 'unavailable')
  hooks.status = async () => info
  store.refresh()
  await setImmediate()
  assert.equal(first(), 'remote-3')
})

test('detection resolves the selected service, common eligible accounts and the real adapter and effort', () => {
  const row = (id: string) => ({ id, name: id, key: id, description: '', available: true, visible: true, isDefault: false })
  const group = (id: string): Group => ({ id, name: id, models: [
    row('m'), { ...row('private'), serviceHidden: true }, { ...row('other'), visible: false },
    { ...row('disabled'), accountEnabled: false }, { ...row('audio'), inputModalities: ['audio'] },
    { ...row('offline'), available: false },
  ] })
  const a = group('a')
  const b = group('b')
  b.models.push({ ...row('n'), routeProvider: 'route-b', reasoning: { efforts: [{ id: 'high', name: 'H' }] } })
  const service = { id: 's', name: 'service', routes: [{ group: a }, { group: b, label: 'B' }] }
  const [entry] = detectionEntries([{ id: 'brand', name: 'Brand', services: [service] }], 'original', { 'route-b/n': 'high' })
  assert(entry)
  assert.deepEqual(routesFor(entry, ['m']).map(r => r.account), ['a', 'b'])
  assert.deepEqual(routesFor(entry, ['n', 'm']).map(r => r.account), ['b'])
  assert.deepEqual(routesFor(entry, ['n'])[0]?.targets.find(t => t.model === 'n'),
    { model: 'n', name: 'n', provider: 'route-b', effort: 'high' })
  assert.deepEqual(entry.routes.find(r => r.account === 'a')?.targets.map(t => t.model), ['m'])
  assert.deepEqual(routesFor(entry, ['private']), [])
})

function fixture(noUsage = false, vision = false) {
  const log = { models: 0, loads: 0, prompts: [] as string[], scores: [] as Answer[][], disposed: false,
    uploads: [] as string[], contents: [] as string[] }
  const hooks = { available: () => true, respond: async (_signal: AbortSignal) => 'private-numeric-answer' }
  const llm = {
    attachments: {
      async admitPromptContent(parts: { data: string; mediaType: string }[]) {
        return parts.map(({ data, mediaType }, index) => {
          assert.equal(mediaType, 'image/png')
          log.uploads.push(data)
          return { type: 'image', attachment: { id: 'attachment-' + index } }
        })
      },
    },
    async listModels(provider: string) {
      log.models++
      assert.equal(provider, target.provider)
      return hooks.available() ? [{ id: 'm', inputModalities: vision ? ['text', 'image'] : ['text'] }] : []
    },
    async prepareCall(config: object) {
      assert.deepEqual(config, { provider: target.provider, model: target.model, reasoningEffort: target.effort })
      return { config, async *stream(input: { signal: AbortSignal; messages: { role: string; content: { text: string }[] }[] }) {
        assert.equal(input.messages.length, 1)
        assert.equal(input.messages[0]?.role, 'user')
        assert(!('tools' in input))
        const { content } = input.messages[0]!
        log.prompts.push(content.find(c => c.text)!.text)
        log.contents.push(JSON.stringify(content))
        const response = await hooks.respond(input.signal)
        yield { type: 'text-delta', text: response }
        yield { type: 'usage', usage: noUsage ? { inputTokens: 0, outputTokens: 0 } :
          { inputTokens: 10, outputTokens: 45, cacheReadTokens: 20, cacheWriteTokens: 5 } }
        yield { type: 'finish', reason: { kind: 'stop' } }
      } }
    },
  } as unknown as Parameters<typeof runDetection>[0]
  const engine: Engine = {
    countNumbers(text) { return text.match(/\d+/g)?.length ?? 0 },
    async load(settings) {
      log.loads++
      return { builtAt: '2026-01-01', questions: Array.from({ length: settings.count },
        (_, n) => ({ prompt: 'q' + n, expected_count: 300 + n,
          ...(vision && { image: { png: 'png-q' + n, text: 'see image' } }) })) }
    },
    async score(answers) {
      log.scores.push(answers)
      return { decision: 'scored', confidence: 0.92, candidates: [], used: answers.length, replay: false }
    },
    dispose() { log.disposed = true },
  }
  const progress: Progress = { phase: 'loading', completed: 0 }
  const run = (parallel = true) => runDetection(llm, engine, target, { ...defaults, parallel }, progress, new AbortController().signal)
  return { log, hooks, engine, llm, progress, run }
}

test('legacy preferences stay text-only, comparisons always budget two full groups', () => {
  const { mode, ...legacy } = defaults
  assert.equal(mode, 'text')
  assert(validPreferences(legacy))
  assert.equal(requestsPerModel(legacy), 3)
  assert.equal(requestsPerModel({ ...defaults, mode: 'compare' }), 6)
  assert.equal(requestsPerModel({ ...defaults, mode: 'image', count: 1 }), 1)
})

test('comparison reuses challenges, scores independently and meters six distinct requests', async t => {
  const { log, progress, llm, engine } = fixture(false, true)
  const ledger = new UsageLedger()
  t.after(() => ledger.close())
  const record = detectionRecorder(ledger, () => assert.fail('ledger'))
  await runDetection(llm, engine, target, { ...defaults, mode: 'compare' }, progress, new AbortController().signal,
    performance.now(), { id: 'probe', current: () => record, pricing: async () => row => row.total / 100 })
  assert.equal(progress.error, undefined)
  assert.equal(progress.completed, 6)
  assert.equal(log.loads, 1)
  assert.deepEqual(log.prompts, ['q0', 'q1', 'q2', 'see image', 'see image', 'see image'])
  assert.deepEqual(log.uploads, log.prompts.slice(0, 3).map(q => 'png-' + q))
  for (const [i, content] of log.contents.slice(3).entries()) {
    assert(content.includes('attachment-' + i))
    assert(!content.includes('q' + i))
  }
  assert.equal(log.scores.length, 2)
  assert.deepEqual(log.scores[0], log.scores[1])
  assert.equal(progress.comparison?.text.result?.used, 3)
  assert.equal(progress.comparison?.image.result?.used, 3)
  const samples = samplesOf(progress)
  assert.equal(usageSummary(samples).total, 480)
  assert.equal(totalCost(samples), 4.8)
  assert.equal(totalCost([...samples, { state: 'failed', offsetMs: 1, expected: 300, received: 0 }]), undefined)
  const rows = [...ledger.snapshot(new Map()).blocks.values()].flatMap(b => b.records)
  assert.equal(rows.length, 6)
  assert(!/q0|png-|attachment-|private-numeric-answer/.test(JSON.stringify({ rows, progress })))
})

test('a missing capability, failed renderer or incomplete attachment cannot trigger a text fallback', async () => {
  for (const reason of ['unsupported', 'renderer', 'attachments', 'missing']) {
    const { log, progress, llm, engine } = fixture(false, reason !== 'unsupported')
    if (reason === 'renderer') engine.load = async (_p, _s, report) => { report?.('rendering'); throw new Error() }
    if (reason === 'attachments') llm.attachments = { admitPromptContent: async () => [] }
    if (reason === 'missing') delete llm.attachments
    await runDetection(llm, engine, target, { ...defaults, mode: 'compare' }, progress, new AbortController().signal)
    assert.equal(progress.error, reason === 'unsupported' ? 'noVision' : 'renderFailed')
    assert.equal(log.prompts.length, 0)
  }
})

test('a failed first group, cancellation or revoked availability prevents the second group', async () => {
  for (const reason of ['failed', 'cancelled', 'unavailable']) {
    const { log, hooks, progress, llm, engine } = fixture(false, true)
    const controller = new AbortController()
    if (reason === 'failed') hooks.respond = async () => { throw new Error() }
    const score = engine.score
    engine.score = async (answers, signal) => {
      if (reason === 'cancelled') controller.abort()
      if (reason === 'unavailable') hooks.available = () => false
      return score(answers, signal)
    }
    await runDetection(llm, engine, target, { ...defaults, mode: 'compare' }, progress, controller.signal)
    assert.equal(progress.error, reason)
    assert.equal(log.prompts.length, 3)
    assert(!progress.comparison?.image.samples)
    if (reason === 'unavailable') assert(progress.comparison?.text.result)
    else assert.equal(progress.comparison?.image.phase, 'skipped')
  }
})

test('only calibrated, complete, non-replayed rankings can indicate different leaders', () => {
  const ranked = (id: string) => ({ decision: 'scored' as const, confidence: 0.81, used: 3, replay: false,
    candidates: [{ id, name: id, score: 4, probability: 0.81 }] })
  assert.equal(compareRankings(ranked('a'), ranked('a')), 'sameTop')
  assert.equal(compareRankings(ranked('a'), ranked('b')), 'differentTop')
  for (const change of [{ used: 2 }, { replay: true }, { confidence: null }, { candidates: [] }]) {
    assert.equal(compareRankings(ranked('a'), { ...ranked('b'), ...change }), 'inconclusive')
  }
})

test('only generated prompts reach the exact adapter, only answers reach local scoring', async () => {
  const { log, progress, run } = fixture()
  await run()
  assert.equal(progress.result?.confidence, 0.92)
  assert.equal(progress.completed, defaults.count)
  assert.deepEqual(log.prompts, ['q0', 'q1', 'q2'])
  assert.deepEqual(log.scores, [[300, 301, 302].map(expected_count => ({ text: 'private-numeric-answer', expected_count }))])
  assert(!JSON.stringify(progress).includes('private-numeric-answer'))
})

test('reading cache metadata never loads the detector and preparation distinguishes model checks and downloads', async t => {
  const f = fixture()
  f.engine.cacheSize = async () => 370
  const handler = detectionHandler(f.llm, f.engine)
  t.after(handler.dispose)
  const res = await handler.fetch(new Request('http://localhost/', {
    method: 'POST', headers: { 'x-openvulcan': '1' }, body: JSON.stringify({ action: 'cache' }),
  }))
  assert.deepEqual(await res.json(), { bytes: 370 })
  assert.equal(f.log.loads + f.log.models, 0)
  const stages: unknown[] = []
  f.hooks.available = () => { stages.push(f.progress.preparing); return true }
  const load = f.engine.load
  f.engine.load = (settings, signal, report) => {
    stages.push(f.progress.preparing)
    report?.('bankDownload')
    stages.push(f.progress.preparing)
    return load(settings, signal)
  }
  await f.run()
  assert.deepEqual(stages, ['verifyModel', 'loading', 'bankDownload', 'verifyModel'])
  assert.equal(f.progress.preparing, undefined)
})

test('three samples run concurrently and retain identity when responses complete out of order', async () => {
  const f = fixture()
  const answers: ((s: string) => void)[] = []
  f.hooks.respond = () => new Promise(resolve => answers.push(resolve))
  const task = f.run()
  await setImmediate()
  assert.equal(answers.length, 3)
  assert.deepEqual(f.progress.samples?.map(row => row.state), ['waiting', 'waiting', 'waiting'])
  answers[1]!('2, 22')
  await setImmediate()
  assert.deepEqual(f.progress.samples?.map(row => row.received), [0, 2, 0])
  assert.equal(f.progress.completed, 1)
  answers[2]!('3, 33, 333')
  answers[0]!('1')
  await task
  assert.deepEqual(f.log.scores[0]?.map(a => a.text), ['1', '2, 22', '3, 33, 333'])
  assert.deepEqual(f.progress.samples?.map(row => row.expected), [300, 301, 302])
  assert.deepEqual(usageSummary(f.progress.samples!), {
    reports: 3, requests: 3, total: 240, input: 30, output: 135, read: 60, write: 15,
  })
  assert(f.progress.samples?.every(s => s.firstMs! >= 0 && s.elapsedMs! >= s.firstMs!))
})

test('usage uses DSH disjoint buckets, prefers exact totals, and excludes estimates from billing', () => {
  const usage = reportedUsage({ inputTokens: 10, outputTokens: 45, totalTokens: 85, cacheReadTokens: 30 })
  const rows = [{ state: 'done' as const, expected: 300, received: 300, firstMs: 200, elapsedMs: 1700,
    offsetMs: 100, estimated: 105, usage },
    { state: 'streaming' as const, expected: 301, received: 67, offsetMs: 100, firstMs: 400, estimated: 90 }]
  assert.deepEqual(usageSummary(rows), { reports: 1, requests: 2, total: 85, input: 10, output: 45, read: 30, write: undefined })
  assert.deepEqual(sampleMetrics(rows[0]!, 4000), { elapsed: 1700, tokens: 45, estimated: false, speed: 30 })
  assert.deepEqual(sampleMetrics(rows[1]!, 2500), { elapsed: 2400, tokens: 90, estimated: true, speed: 45 })
  assert.equal(usageSummary(rows.slice(1)).total, undefined)
  assert.equal(reportedUsage({ inputTokens: -1, outputTokens: 2 }), undefined)
})

test('detection usage follows the live plugin per sample, never the polling or scoring lifecycle', async t => {
  const f = fixture()
  const ledger = new UsageLedger()
  t.after(() => ledger.close())
  const record = detectionRecorder(ledger, () => assert.fail())
  let active: DetectionRecorder | undefined
  const handler = detectionHandler(f.llm, f.engine, () => active)
  t.after(handler.dispose)
  const send = async (body: object) => (await handler.fetch(new Request('http://localhost/', {
    method: 'POST', body: JSON.stringify(body), headers: { 'x-openvulcan': '1' },
  }))).json()
  const run = async () => {
    const { id } = await send(request)
    await setImmediate()
    const progress = await send({ action: 'status', id })
    assert.equal(progress.phase, 'done')
    await send({ action: 'status', id })
    await send({ action: 'cancel', id })
    return progress
  }
  const rows = () => [...ledger.snapshot(new Map()).blocks.values()].flatMap(b => b.records)
  assert.equal((await run()).completed, 3)
  active = record
  assert.equal(rows().length, 0)
  assert.equal((await run()).completed, 3)
  assert.equal(rows().length, 3)
  assert(rows().every(r => r.source === 'detection' && r.provider === target.provider && r.model === target.model &&
    r.effort === target.effort && r.input === 10 && r.output === 45 && r.read === 20 && r.write === 5 &&
    r.total === 80 && !r.attempt && r.latency != null))
  assert(!JSON.stringify(rows()).includes('private-numeric-answer'))
  f.hooks.respond = async () => { active = undefined; return '1' }
  assert.equal((await run()).completed, 3)
  assert.equal(rows().length, 3)
  f.hooks.respond = async () => { active = record; return '2' }
  assert.equal((await run()).completed, 3)
  assert.equal(rows().length, 3)
  let i = 0
  f.hooks.respond = async () => { if (++i === 2) throw new Error('no report'); return '3' }
  f.engine.score = async () => { throw new Error('failed after sampling') }
  assert.equal((await run()).error, 'dataFailed')
  assert.equal(rows().length, 5)
})

test('interrupted sampling settles only the last actual usage, never estimated progress', async t => {
  const f = fixture()
  const ledger = new UsageLedger()
  t.after(() => ledger.close())
  const record = detectionRecorder(ledger, () => assert.fail())
  const stop = new AbortController()
  let index = 0
  f.llm.prepareCall = (async () => {
    const i = index++
    return { config: {}, async *stream() {
      yield { type: 'text-delta', text: '1,2,3' }
      if (!i) {
        yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 2 } }
        yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 10, totalTokens: 15 } }
      }
      await new Promise(resolve => stop.signal.addEventListener('abort', resolve, { once: true }))
    } }
  }) as unknown as typeof f.llm.prepareCall
  const running = runDetection(f.llm, f.engine, target, defaults, f.progress, stop.signal, performance.now(),
    { id: 'cancelled', current: () => record })
  await setImmediate()
  stop.abort()
  await running
  const rows = [...ledger.snapshot(new Map()).blocks.values()].flatMap(b => b.records)
  assert.equal(f.progress.error, 'cancelled')
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.total, 15)
  assert.equal(rows[0]?.attempt, true)
})

test('one failed parallel response still scores completed samples without retrying', async () => {
  const f = fixture()
  let n = 0
  f.hooks.respond = async () => { if (++n === 2) throw new Error('private'); return '1,2,3' }
  await f.run()
  assert.equal(n, 3)
  assert.deepEqual(f.progress.samples?.map(s => s.state), ['done', 'failed', 'done'])
  assert.deepEqual(f.log.scores[0]?.map(a => a.expected_count), [300, 302])
  assert.equal(f.progress.result?.used, 2)
  assert.equal(usageSummary(f.progress.samples!).reports, 2)
})

test('recheck availability before every charge, never retry elsewhere or expose provider errors', async () => {
  const f = fixture()
  f.hooks.available = () => !f.log.prompts.length
  await f.run(false)
  assert.equal(f.progress.error, 'unavailable')
  assert.equal(f.log.prompts.length, 1)
  assert.equal(f.log.scores.length, 0)
  const g = fixture()
  g.hooks.respond = async () => { throw new Error('sensitive upstream payload') }
  await g.run(false)
  assert.equal(g.progress.error, 'failed')
  assert(!JSON.stringify(g.progress).includes('sensitive'))
  assert.equal(g.log.prompts.length, 1)
})

test('cancellation releases a stalled catalog before any SDK or model work', async () => {
  const f = fixture()
  const stop = new AbortController()
  f.llm.listModels = async () => new Promise(() => {})
  const operation = runDetection(f.llm, f.engine, target, defaults, f.progress, stop.signal)
  stop.abort()
  await operation
  assert.equal(f.progress.error, 'cancelled')
  assert.equal(f.log.loads, 0)
  assert.equal(f.log.prompts.length, 0)
})

test('the detection route requires confirmation and supported options, isolates concurrent jobs and aborts on disable', async () => {
  const f = fixture()
  const handler = detectionHandler(f.llm, f.engine)
  const send = (body: object, header = '1') => handler.fetch(new Request('http://localhost/', {
    method: 'POST', body: JSON.stringify(body), headers: { 'x-openvulcan': header },
  }))
  assert.equal((await send(request, '0')).status, 403)
  assert.equal((await send({ ...request, confirmed: false })).status, 400)
  for (const option of [{ source: 'http://localhost' }, { count: 20 }, { timeout: 0 },
    { mode: 'compare', count: 1 }, { mode: 'invalid' }]) {
    assert.equal((await send({ ...request, settings: { ...defaults, ...option } })).status, 400)
  }
  assert.equal(f.log.loads, 0)
  let stopped = false
  f.hooks.respond = async signal => new Promise((_resolve, reject) => signal.addEventListener('abort', () => {
    stopped = true
    reject(signal.reason)
  }))
  const { id } = await (await send(request)).json()
  await setImmediate()
  assert.equal((await send(request)).status, 409)
  assert.equal((await send({ action: 'status', id: 'wrong' })).status, 404)
  await send({ action: 'cancel', id })
  await setImmediate()
  assert(stopped)
  assert.equal((await (await send({ action: 'status', id })).json()).error, 'cancelled')
  stopped = false
  await send(request)
  await setImmediate()
  assert.equal((await (await send({ action: 'status', id })).json()).error, 'cancelled')
  handler.dispose()
  assert(stopped && f.log.disposed)
  assert.equal((await send(request)).status, 503)
  assert.equal(f.log.scores.length, 0)
})

test('client cancellation reaches the host while a status request is pending', async t => {
  const stop = new AbortController()
  const calls: string[] = []
  let unblock: (value: Response) => void
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const data = JSON.parse(String(init.body))
    calls.push(data.action)
    if (data.action === 'status') return new Promise<Response>(resolve => { unblock = resolve })
    return Response.json({ id: 'test' })
  })
  const job = testModel(target, defaults, stop.signal, () => assert.fail())
  await setImmediate()
  stop.abort()
  assert.deepEqual(calls, ['start', 'status', 'cancel'])
  unblock!(Response.json({ phase: 'done', completed: 0, error: 'cancelled' }))
  assert.equal((await job).error, 'cancelled')
})

test('a lost cancellation response retains completed text results and stops image progress', async t => {
  const stop = new AbortController()
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body))
    if (action === 'start') return Response.json({ id: 'test' })
    if (action === 'cancel') throw new Error('network unavailable')
    return Response.json({ phase: 'sampling', completed: 3, comparison: {
      text: { phase: 'done', completed: 3 },
      image: { phase: 'sampling', completed: 0, samples: [{ state: 'waiting' }, { state: 'pending' }] },
    } })
  })
  const progress = await testModel(target, { ...defaults, mode: 'compare' }, stop.signal, () => stop.abort())
  assert.equal(progress.error, 'cancelled')
  assert.deepEqual(progress.comparison?.text, { phase: 'done', completed: 3 })
  assert.deepEqual(progress.comparison?.image.samples?.map(s => s.state), ['cancelled', 'skipped'])
})

test('a partial host directory is rechecked on the next detection visit', async t => {
  const { store, first, reads } = directoryFixture(true)
  t.after(store.attach())
  const leave = store.subscribe(() => {})
  await setImmediate()
  assert.equal(first(), 'local')
  leave()
  t.after(store.subscribe(() => {}))
  await setImmediate()
  assert.equal(first(), 'remote-1')
  assert.equal(reads.catalog, 1)
})

test('empty adapter usage leaves the estimate visible and creates no reported totals', async () => {
  const f = fixture(true)
  await f.run()
  assert.equal(usageSummary(f.progress.samples!).reports, 0)
  assert.equal(sampleMetrics(f.progress.samples![0]!, 4000).estimated, true)
})
