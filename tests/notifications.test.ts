import assert from 'node:assert/strict'
import { test } from 'node:test'
import { watchOutcomes } from '../packages/openvulcan/src/notifications.ts'
import { defaults, loadSettings, message } from '../packages/notifications/client.ts'
import { noticeLocales } from '../packages/notifications/locales.ts'
import { Outcomes, sessionLimit } from '../packages/notifications/outcomes.ts'

test('notifications require explicit device opt-in and a valid preference record', () => {
  assert.equal(defaults.enabled, false)
  assert.equal(defaults.showTitle, false)
  for (const raw of [null, 'broken', '{"enabled":true}', '{"enabled":1}', 'null']) {
    assert.deepEqual(loadSettings(raw), defaults)
  }
  const settings = { ...defaults, enabled: true, completed: false }
  assert.deepEqual(loadSettings(JSON.stringify(settings)), settings)
})

test('live turn outcomes expire and cancellation cannot reuse the previous result', () => {
  const data = new Outcomes()
  assert.equal(data.get('one'), undefined)
  data.end('one', 1, 'completed', 100)
  data.end('two', 2, 'error', 101)
  assert.deepEqual(data.get('one', 110), { seq: 1, kind: 'completed' })
  assert.deepEqual(data.get('two', 110), { seq: 2, kind: 'error' })
  data.end('one', 3, 'aborted', 120)
  assert.equal(data.get('one', 121), undefined)
  assert.equal(data.get('two', 100_000), undefined)
  for (const kind of ['interrupted', 'forked', 'blocked', 'max-tokens', 'other']) {
    data.end('one', 4, kind)
    assert.equal(data.get('one'), undefined)
  }
})

test('notification lookup stays bounded across sessions and clears on a new turn', () => {
  const data = new Outcomes()
  for (let i = 0; i <= sessionLimit; i++) data.end(String(i), i, 'completed')
  assert.equal(data.get('0'), undefined)
  assert.equal(data.get('1')?.seq, 1)
  data.clear('1')
  assert.equal(data.get('1'), undefined)
})

test('system notification body is generic unless a short, single-line title is explicitly supplied', () => {
  for (const locale of Object.values(noticeLocales)) {
    const t = (k: keyof typeof locale) => locale[k]
    assert.equal(message(t, 'error').body, locale.error)
    assert.equal(message(t, 'completed').body, locale.completed)
    const titled = message(t, 'completed', 'X\nY\u202e' + '📌'.repeat(120))
    assert.match(titled.body, /X Y/)
    assert(!/[\p{Cc}\p{Cf}]/u.test(titled.body))
    assert(!titled.body.endsWith('\ud83d'))
    assert(!titled.body.includes('📌'.repeat(100)))
  }
})

test('Bot notifications have one owner per turn, including user takeover and component disable', () => {
  const data = new Outcomes()
  const session = { id: 'same-workspace-session', header: { agentPreset: 'openvulcan-assistant' } }
  let emit!: (session: object, event: object) => void
  let active = true, seq = 0
  watchOutcomes({
    on: (_key: string, callback: typeof emit) => { emit = callback },
    get: () => active ? (_: string, m: { id: string }) => m.id === 'delegated' ? 'botTask' : undefined : undefined,
  } as unknown as Parameters<typeof watchOutcomes>[0], data)
  function turn(kind: string, id = 'normal') {
    emit(session, { type: 'turn/start' })
    emit(session, { type: 'user/message', data: { source: { kind }, id } })
    emit(session, { type: 'turn/end', seq: ++seq, data: { reason: { kind: 'completed' } } })
    return data.get(session.id)
  }
  assert.equal(turn('user'), undefined)
  session.header.agentPreset = 'standard'
  for (const kind of ['cobot', 'cobot-crew-agent', 'goal', 'user']) {
    assert.equal(turn(kind, 'delegated'), undefined)
    assert.equal(turn('user')?.seq, seq)
  }
  active = false
  assert.equal(turn('goal', 'delegated')?.seq, seq)
})
