import { contextParts } from '../packages/usage/estimates.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as sdk from '@deepseek-ai/dsh-llm'
import { State } from '../packages/collaboration/assistant/core/state.ts'
import { conversation, priorDialogue } from '../packages/collaboration/assistant/core/cobot.ts'
import { CrewStore } from '../packages/collaboration/assistant/core/cobot-crew-store.ts'
import { crewReply } from '../packages/collaboration/assistant/core/cobot-crew-chat.ts'
import { hostModel } from '../packages/collaboration/assistant/core/model.ts'
import { speakerMeter } from '../packages/collaboration/assistant/core/crew-context.ts'
import { chatWindow, speakerSession } from '../packages/collaboration/assistant/core/context-window.ts'
import { nativeFeedback } from '../packages/collaboration/assistant/core/compression.ts'

function setup(t) {
  const path = mkdtempSync(join(tmpdir(), 'ov-context-'))
  let state = new State(path), store = new CrewStore(state)
  t.after(() => { state.close(); rmSync(path, { recursive: true, force: true }) })
  const windows = { large: 262144, small: 8192 }
  const defaults = {}, sessions = {}
  const host = {
    llm: { resolveModelInfo: async (_, model) => ({ context: { contextWindow: windows[model] } }) },
    openvulcanTaskService: () => 'service',
    openvulcanControl: { thresholdDefaults: { get: () => defaults }, thresholdSessions: { get: () => sessions } },
  }
  const ctx = { get: key => host[key] }
  const bot = store.saveBot({ name: 'River', model: { provider: 'account', model: 'large' } }, [])
  const peer = store.saveBot({ name: 'Lake', model: { provider: 'account', model: 'small' } }, [])
  const group = store.saveGroup({ name: 'Study', members: [bot.id, peer.id] })
  const calls = [], events = [], allowed = []
  const speaker = async (room = bot.id, options = {}) => {
    const message = store.append(room, 'user', options.text ?? 'current request')
    return crewReply(store, {
      ctx, room, members: room === group.id ? [bot, peer] : [bot], targets: [bot.id],
      group: room === group.id ? group : undefined,
      signal: new AbortController().signal, draft() {}, check() {}, taskStatus() {},
      capabilities: () => ({ allowed, tools: {}, origins: new Set() }),
      compressing: (_, active) => events.push(active),
      model: async req => { calls.push(req); return { text: req.input.dialogue ? 'summary-' + calls.length : 'reply' } },
      ...options,
    }, message)
  }
  return { bot, peer, group, host, windows, defaults, sessions, speaker, calls, events, allowed,
    get store() { return store },
    reopen() { state.close(); state = new State(path); store = new CrewStore(state) },
    fill(n, room = bot.id, size = 320, sources = []) {
      return Array.from({ length: n }, (_, i) => store.append(room, 'user', 'entry-' + i + ' ' + '文'.repeat(size), undefined, sources))
    },
  }
}

test('The main Bot can read past their checkpoint without exposing hidden journal entries or the current turn', () => {
  const text = value => ({content:[{type:'text',text:value}]})
  const user = value => ({type:'user/message',data:{...text(value), source:{kind:'user'}}})
  const reply = value => ({type:'assistant/message',data:{message:text(value)}})
  const original = '测试'.repeat(2400)
  const events = [
    user('previous'), reply(original), {type:'tool/result',data:text('tool-only')},
    {type:'turn/end',data:{}}, user('removed'), reply('removed-reply'),
    {type:'turn/end',data:{}}, {type:'user/message',data:{source:{kind:'schedule'},...text('automation')}},
    {type:'turn/start',data:{}}, user('current'),
  ].map((e,seq)=>({...e,seq}))
  const session = {header:{createdAt:1},snapshotEvents:()=>events}
  const read = (from,to) => conversation(session,()=>false,from,to,()=>false,0,start=>start!==4)
  const tracked = []
  const page = args => priorDialogue(8,args,read,seq=>tracked.push(seq))
  const first = page({})
  assert.equal(first.matches.length, 1)
  const rest = page(first.next)
  assert.equal(first.matches[0].text + rest.matches[0].text, original)
  assert.deepEqual(rest.matches.slice(1).map(v=>v.text), ['previous'])
  assert.deepEqual(tracked, [1,1])
  assert.equal(page({ query:'PREVIOUS' }).matches[0].text, 'previous')
  assert.throws(()=>page({offset:-1}))
})

test('Dynamic history crosses the old byte, token and message limits without clipping recent originals', async t => {
  const f = setup(t)
  const rows = f.fill(142, f.bot.id, 1050)
  await f.speaker()
  assert.equal(f.calls.length, 1)
  assert.deepEqual(f.calls[0].input.history.map(row => row[1]), rows.map(row => row.text))
  assert.equal(f.calls[0].input.owner, 'current request')
  assert.equal(f.calls[0].context.maxTokens, 8192)
  assert.equal(chatWindow(8192, 8192).threshold, 6144)
})

test('An account follows its service threshold, a room can override it, and checkpoints advance after reopening', async t => {
  const f = setup(t)
  const room = f.bot.id
  const route = 'service/large'
  f.defaults[route] = 4800
  const session = speakerSession(room, room)
  f.sessions[session] = { route, tokens: 0 }
  f.fill(18)
  await f.speaker()
  assert.equal(f.calls.length, 1)
  f.sessions[session] = { route: 'service/small', tokens: 0 }
  await f.speaker()
  const batch = f.calls[1].input.dialogue
  assert(batch.length > 1)
  assert.equal(f.calls[2].input.historySummary, 'summary-2')
  assert.equal(f.calls[2].input.history.at(-1)[1], 'reply')
  assert.deepEqual(f.events, [true, false])
  assert.equal(f.calls[1].tools, undefined)
  assert.deepEqual(f.calls[1].usageOrigin, f.calls[2].usageOrigin)
  f.reopen()
  await f.speaker()
  assert.equal(f.calls.at(-1).input.historySummary, 'summary-2')
  assert.equal(f.calls.length, 4)
  f.fill(18, room, 267)
  await f.speaker()
  const delta = f.calls.at(-2).input
  assert.equal(delta.previousSummary, 'summary-2')
  const first = new Set(batch.map(row => row[1]))
  assert(delta.dialogue.every(row => !first.has(row[1])))
  assert(speakerMeter(f.store, room, room, f.bot.model).summarized)
  assert(!speakerMeter(f.store, room, room, f.peer.model).used)
})

test('native feedback needs a matched, committed summary and survives restart only for the same session and route', t => {
  const f = setup(t)
  let used = 100000
  const session = { id: 'main', requestContext: () => ({ provider: 'p', model: 'm', contextWindow: 131072 }) }
  const feedback = nativeFeedback(f.store.state, () => used)
  const emit = (event, id, error) => feedback.event(session,
    { type: 'compaction/' + event, data: { compactionId: id, error } })
  emit('start', 'wrong')
  emit('summary', 'wrong')
  emit('end', 'another')
  emit('start', 'failed')
  emit('summary', 'failed')
  emit('end', 'failed', 'failure')
  assert(!feedback.read('main', 'p', 'm'))
  emit('start', 'ok')
  emit('summary', 'ok')
  used = 34000
  emit('end', 'ok')
  f.reopen()
  const reloaded = nativeFeedback(f.store.state, () => used)
  const result = reloaded.read('main', 'p', 'm')
  assert.equal(result.before, 100000)
  assert.equal(result.after, used)
  assert(!reloaded.read('main', 'another', 'm'))
  assert(!reloaded.read('main', 'p', 'other'))
  assert(!reloaded.read('other', 'p', 'm'))
})

test('the next automatic turn uses the measured summary and retained text, while a locked node stays fixed', async t => {
  const auto = setup(t), locked = setup(t)
  for (const f of [auto, locked]) {
    const room = f.bot.id
    const window = f.windows.large = 32768
    f.fill(30, room, 850)
    await f.speaker()
    f.reopen()
    const sample = speakerMeter(f.store, room, room, f.bot.model).feedback
    assert(sample.after > 0 && sample.after < sample.before)
    assert(!speakerMeter(f.store, room, room, { ...f.bot.model, provider: 'other' }).feedback)
    const { automatic, threshold } = chatWindow(window, 0, sample)
    assert(threshold < automatic)
    const pinned = chatWindow(window, automatic, sample)
    assert.equal(pinned.threshold, automatic)
    assert.equal(chatWindow(window * 2, 0, sample).threshold, chatWindow(window * 2, 0).threshold)
    if (f === locked) f.sessions[speakerSession(room, room)] = { route: 'service/large', tokens: automatic }
    f.fill(1, room, Math.floor((automatic + threshold) / 2) - sample.after)
    const count = f.calls.length
    await f.speaker()
    assert.equal(f.calls.length - count, f === locked ? 1 : 2)
  }
})

test('Group budgets, summaries and source revocation are isolated per speaker and never enter private chat', async t => {
  const f = setup(t)
  f.allowed.push('/shared')
  const room = f.group.id
  const rows = f.fill(27, room, 350, ['/shared'])
  await f.speaker(room, { targets: [f.bot.id, f.peer.id] })
  const chats = f.calls.filter(c => c.input.owner)
  assert.equal(chats.find(c => c.route.model === 'large').input.history.length, rows.length)
  assert(chats.find(c => c.route.model === 'small').input.historySummary)
  assert.equal(f.calls.filter(c => c.input.dialogue).length, 1)
  assert(!speakerMeter(f.store, room, f.bot.id, f.bot.model).summarized)
  assert(speakerMeter(f.store, room, f.peer.id, f.peer.model).feedback)
  assert(!speakerMeter(f.store, room, f.bot.id, f.bot.model).feedback)
  await f.speaker()
  assert(!f.calls.at(-1).input.historySummary && !f.calls.at(-1).input.history)
  f.allowed.length = 0
  await f.speaker(room, { targets: [f.peer.id] })
  const req = f.calls.at(-1)
  assert(!req.input.historySummary && !JSON.stringify(req.input).includes('entry-'))
  assert.equal(req.tools.ovbot_conversation_search.run({ query: 'entry-' }).matches.length, 0)
  f.store.removeMessage(room, rows[0].id)
  assert(!speakerMeter(f.store, room, f.peer.id, f.peer.model).summarized)
  assert(!speakerMeter(f.store, room, f.peer.id, f.peer.model).feedback)
})

test('Search pages and turn-local refs re-read full originals and reject removed or out-of-scope messages', async t => {
  const f = setup(t)
  const room = f.bot.id
  f.allowed.push('/project')
  const [old] = f.fill(1, room, 7100, ['/project'])
  f.fill(29, room, 50)
  await f.speaker()
  const tools = f.calls.at(-1).tools
  const search = tools.ovbot_conversation_search.run
  const read = tools.ovbot_conversation_read.run
  const first = search({ query: 'entry-' })
  assert(first.nextOffset)
  const second = search({ query: 'entry-', offset: first.nextOffset })
  const ref = second.matches.find(row => row.message[1].endsWith('…')).ref
  const head = read({ ref })
  const mid = read({ ref, offset: head.nextOffset })
  const tail = read({ ref, offset: mid.nextOffset })
  assert.equal(head.text + mid.text + tail.text, old.text)
  f.allowed.length = 0
  assert(read({ ref }).error)
  f.store.removeMessage(room, old.id)
  assert(read({ ref }).error)
})

test('A deletion during summarization prevents a stale checkpoint, even after reopening', async t => {
  const f = setup(t)
  f.defaults['service/large'] = 5000
  const [first] = f.fill(30)
  await assert.rejects(f.speaker(f.bot.id, { model: async req => {
    assert(req.input.dialogue)
    f.store.removeMessage(f.bot.id, first.id)
    return { text: 'stale' }
  } }), /conflict/)
  f.reopen()
  assert(!speakerMeter(f.store, f.bot.id, f.bot.id, f.bot.model).summarized)
})

test('A clipped summary does not advance the checkpoint or replace the original owner message', async t => {
  const f = setup(t)
  f.defaults['service/large'] = 4400
  const original = f.fill(31)
  const result = await f.speaker(f.bot.id, { model: async req => {
    if (req.input.dialogue) throw Error('model_output_limit')
    assert.equal(req.input.owner, 'current request')
    assert(req.input.historyIncomplete)
    assert.equal(req.input.history.at(-1)[1], original.at(-1).text)
    assert(req.tools.ovbot_conversation_search.run({}).matches.length > 0)
    return { text: 'done' }
  } })
  assert.equal(result.text, 'done')
  const status = speakerMeter(f.store, f.bot.id, f.bot.id, f.bot.model)
  assert(!status.summarized && status.partial)
  await f.speaker()
  assert(f.calls[0].input.dialogue.some(row => row[1] === original[0].text))
})

test('Fixed input that exceeds the available window fails before a summary or chat is billed', async t => {
  const f = setup(t)
  f.windows.large = 256
  f.fill(10)
  await assert.rejects(f.speaker(), /model_input_limit/)
  assert.equal(f.calls.length, 0)
})

function* answer() {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text: 'done' }
  yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } }
  yield { type: 'usage', usage: { inputTokens: 33, cacheReadTokens: 7, outputTokens: 4 } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

test('Overflow retries one step without executing a completed tool twice or losing its result', async t => {
  const f = setup(t)
  f.fill(40)
  let calls = 0
  const requests = []
  f.host.llm.stream = async function* (req) {
    requests.push(req)
    if (requests.length === 1) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: 'one', name: 'act', argumentsDelta: '{}' }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'one', name: 'act', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
    } else if (requests.length === 2) yield { type: 'finish', reason: { kind: 'error', failure: { code: 'CONTEXT_LENGTH_EXCEEDED' } } }
    else yield* answer()
  }
  await f.speaker(f.bot.id, {
    model: hostModel({ get: key => f.host[key] }, sdk),
    capabilities: () => ({ allowed: [], origins: new Set(), tools: {
      act: { fields: [], description: 'Act', run() { calls++; return { ok: true } } },
    } }),
  })
  assert.equal(calls, 1)
  assert.equal(requests.length, 3)
  const owner = req => JSON.parse(req.messages[0].content[0].text)
  assert(owner(requests[2]).history.length < owner(requests[1]).history.length)
  assert.equal(owner(requests[2]).owner, owner(requests[1]).owner)
  assert.deepEqual(requests[1].messages.slice(1), requests[2].messages.slice(1))
  const meter = speakerMeter(f.store, f.bot.id, f.bot.id, f.bot.model)
  assert.equal(meter.used, 44)
  const parts = contextParts(meter.used, meter.breakdown)
  assert(parts.messageTokens > 0)
  assert.equal(parts.systemTokens + parts.toolsTokens + parts.messageTokens, meter.used)
  assert(meter.recovered)
})

test('Only retry reducible context overflows, never rate limits or quota failures', async t => {
  const f = setup(t)
  const model = hostModel({ get: key => f.host[key] }, sdk)
  for (const [status, error, attempts] of [[413, /model_input_limit/, 1], [403, /model_forbidden/, 1],
    [413, /model_input_limit/, 2], [402, /model_quota/, 1], [429, /model_rate_limit/, 1]]) {
    let count = 0
    f.host.llm.stream = async function* () { count++; throw { status } }
    await assert.rejects(f.speaker(f.bot.id, { model }), error)
    assert.equal(count, attempts)
  }
})

test('explicit handoff folds previous dialogue once per speaker and preserves the original messages after restart', async t => {
  const f = setup(t)
  const originals = f.fill(4, f.group.id, 60)
  await f.speaker(f.group.id, {text:'/part continue'})
  assert.deepEqual(f.calls[0].input.dialogue.map(r => r[1]), originals.map(r => r.text))
  assert.equal(f.calls[1].input.historySummary, 'summary-1')
  assert.equal(f.calls[1].input.history, undefined)
  f.reopen()
  await f.speaker(f.group.id)
  assert.equal(f.calls.at(-1).input.historySummary, 'summary-1')
  assert(f.store.messages(f.group.id, 20).some(m => m.text === originals[0].text))
})

test('private members cannot be put in a group or converted in place behind a group', t => {
  const f = setup(t)
  const hidden = f.store.saveBot({name:'Personal', privateBot:true, model:f.bot.model}, [])
  assert.throws(() => f.store.saveGroup({name:'Public', members:[hidden.id,f.bot.id]}))
  assert.throws(() => f.store.saveBot({...f.bot, privateBot:true}, []))
  f.reopen()
  assert(f.store.bots().find(b => b.id === hidden.id)?.privateBot)
})

test('displayed composition fits the measured total even for old or independently estimated components', () => {
  assert.equal(contextParts(19, undefined), undefined)
  const raw = Object.freeze({systemTokens: 504, toolsTokens: 309, messageTokens: 77})
  for (const used of [0, 1, 35, 890, 165000]) {
    const counts = Object.values(contextParts(used, raw))
    assert(counts.every(value => Number.isSafeInteger(value) && value >= 0))
    assert.equal(counts.reduce((a,b) => a+b), used)
  }
})
