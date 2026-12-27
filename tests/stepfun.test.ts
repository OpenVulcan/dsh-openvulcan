import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stepLogin } from '../packages/accounts/stepfun.ts'
import { ProviderLogin } from '../packages/accounts/login.ts'
import { parseQuota } from '../packages/accounts/quota.ts'
import { transcript } from '../packages/media/stepfun.ts'
import { validateInference } from '../packages/model-catalog/runtime.ts'
import { seedCatalog } from './seed-catalog.ts'

const init = () => ({ status: 0, flow_id: 'flow-42', poll_interval_sec: 1, expires_at: Math.floor(Date.now() / 1000) + 120 })

test('Step Plan device approval is region-bound and saves only the approved API key', async t => {
  let token = '', polls = 0, saves = 0
  const login = new ProviderLogin()
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const req = new Request(url, options)
    const auth = req.headers.get('authorization')!
    assert.equal(req.redirect, 'error')
    assert.equal(new URL(url).origin, 'https://platform.stepfun.ai')
    if (req.method === 'POST') {
      token = auth
      assert.match(token, /^Bearer [0-9a-f]{64}$/)
      const data = await req.json()
      assert.equal(data.profile, 'step_plan_oversea')
      assert.equal(data.origin, 'https://platform.stepfun.ai')
      return Response.json({ ...init(), url: 'https://untrusted.invalid' })
    }
    assert.equal(auth, token)
    assert(url.endsWith('/cli-login/poll/flow-42'))
    assert.equal(saves, 0)
    assert.equal(login.challenge?.url, 'https://platform.stepfun.ai/cli-login-remote?flow_id=flow-42')
    assert(!JSON.stringify(login.challenge).includes(token.slice(7)))
    return ++polls === 1 ? Response.json({ state: 'pending' }) :
      Response.json({ state: 'ready', credential: { api_key: 'approved-key', session: 'discard' } })
  })
  login.device({ id: 'id', provider: 'stepfun-plan-global', label: 'Plan', binding: 'global' }, async credential => {
    assert.deepEqual(credential, { type: 'api_key', key: 'approved-key' })
    saves++
  }, finish)
  await done
  assert.equal(login.failed, undefined)
  assert.equal(saves, 1)
  assert.equal(login.challenge, undefined)
})

test('Step Plan refuses invalid IDs and never polls or commits on cancellation', async t => {
  const controller = new AbortController()
  let count = 0
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'https://platform.stepfun.com/api/stdhttp/v1/cli-login/init')
    assert.equal(JSON.parse(String(options.body)).profile, 'step_plan')
    return Response.json({ ...init(), flow_id: ++count === 1 ? '../invalid' : 'valid' })
  })
  await assert.rejects(stepLogin('stepfun-cn', controller.signal, () => assert.fail()))
  await assert.rejects(stepLogin('stepfun-plan-cn', controller.signal, () => assert.fail()))
  await assert.rejects(stepLogin('stepfun-plan-cn', controller.signal, () => controller.abort()), { name: 'AbortError' })
  assert.equal(count, 2)
})

test('Step quota separates coding windows, partial token snapshots and actual credit buckets', () => {
  const input = (family: string, values: object) => parseQuota('stepfun.v1', JSON.stringify({
    schema_version: 1, observed_at_ms: 1800000000000, plan: { family, state: 'known', name: 'Plan' },
    quota: { state: 'known', allowed: true, windows: [], credit_buckets: [], ...values },
  }))
  const windows = [{ id: 'weekly', limited: false, used_percent: null },
    { id: 'five_hour', limited: true, used_percent: 28.25, resets_at_ms: 1800001000000 }]
  const result = input('coding', { windows })
  assert.equal(result.windows.find(w => w.slot === 'primary')?.remaining, 71.75)
  assert.equal(result.windows.find(w => w.slot === 'weekly')?.unlimited, true)
  assert.throws(() => input('coding', { windows: windows.concat(windows) }))
  assert.throws(() => input('token', { windows }))
  assert.equal(input('token', { state: 'partial', credit_buckets: null }).partial, true)
  const grants = input('token', { credit_buckets: [{ type: 'subscription', total: '5000', remaining: '4000' }] })
  assert.deepEqual(grants.windows.map(w => w.remaining), [80])
})

test('StepAudio uses the final SSE event across byte splits and rejects incomplete results', async () => {
  const headers = { 'Content-Type': 'text/event-stream; charset=utf-8' }
  const first = 'data: {"type":"transcript.text.delta","delta":"part"}\r\n\r\n'
  const bytes = Buffer.from(first + 'data: {"type":"transcript.text.done","text":"你好"}\n\n')
  const stream = new ReadableStream({ start(c) {
    for (const byte of bytes) c.enqueue(Uint8Array.of(byte))
    c.close()
  } })
  assert.deepEqual(await transcript(new Response(stream, { headers })), { text: '你好' })
  await assert.rejects(transcript(new Response(first, { headers })))
  await assert.rejects(transcript(new Response('data: {"type":"error"}\n\n', { headers })))
})

test('a signed Step Plan entry cannot reuse an API-only audio model or change the recipient', () => {
  const step = structuredClone(seedCatalog().provider('stepfun')!)
  const entry = step.media!.find(e => e.providerId === 'stepfun-plan-cn')!
  assert(entry)
  validateInference(step)
  entry.models.push({ id: 'stepaudio-3-tts', name: 'TTS', billing: 'plan', action: 'speech' })
  assert.throws(() => validateInference(step))
  entry.models.pop()
  entry.providerId = 'my-server'
  assert.throws(() => validateInference(step))
})
