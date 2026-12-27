// Loaded only by the matrix's isolated Web process. No fixture endpoint ships in the archive.
// 仅在矩阵独立 Web 测试进程预加载，发行包中没有测试地址或开关。
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import assert from 'node:assert/strict'

import { imageAPI, imageTurn, toolRequest } from './images-upstream.mjs'

const home = process.env.DSH_HOME
const plan = 'https://api.openai.com/v1'
const issuer = 'https://auth.openai.com'
const client = 'fixture-app'
const native = globalThis.fetch
const log = event => appendFileSync(join(home, 'events.jsonl'), JSON.stringify(event) + '\n')
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
let pair
let catalogChecks = 0

function token(request) {
  const form = new URLSearchParams(request.body)
  assert.equal(form.get('resource'), plan)
  assert.equal(form.get('client_id'), client)
  const refresh = form.get('grant_type') === 'refresh_token'
  const result = {
    scope: 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
    token_type: 'Bearer', expires_in: refresh ? 3600 : 60, refresh_token: refresh ? 'rotated' : 'original',
    access_token: refresh ? 'fixture-renewed' : 'fixture-expiring',
  }
  if (refresh) assert.equal(form.get('refresh_token'), 'original')
  else {
    assert.equal(form.get('grant_type'), 'authorization_code')
    assert.equal(form.get('code'), 'fixture-code')
    const info = JSON.parse(readFileSync(join(home, 'auth.json')))
    assert.equal(form.get('redirect_uri'), info.callback)
    assert.equal(createHash('sha256').update(form.get('code_verifier')).digest('base64url'), info.challenge)
    pair = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const body = encode({ alg: 'RS256', kid: 'test' }) + '.' + encode({
      iss: issuer, aud: client, sub: 'user', nonce: info.nonce, exp: Math.floor(Date.now() / 1000) + 600,
      email: 'tester@example.invalid',
    })
    result.id_token = body + '.' + sign('RSA-SHA256', Buffer.from(body), pair.privateKey).toString('base64url')
  }
  log({ endpoint: form.get('grant_type') })
  return Response.json(result)
}

function windowFor(n) {
  return [
    { type: 'compaction', id: 'cmp_' + n, encrypted_content: 'opaque-fixture-' + n },
    { type: 'message', id: 'msg_saved_' + n, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: 'Saved context ' + n, annotations: [] }] },
  ]
}

function compact(body, headers) {
  assert(headers.get('session-id'))
  assert.equal(body.model, 'gpt-6.3-astra')
  assert(body.stream && !body.store && !body.max_output_tokens)
  assert.equal(body.context_management[0].type, 'compaction')
  assert(body.context_management[0].compact_threshold > 0)
  const history = JSON.stringify(body.input)
  assert(!history.includes('openvulcan.chatgpt.compaction'))
  const prior = body.input.find(item => item.type === 'compaction')
  if (!prior) assert(history.includes('OpenVulcan integration'))
  else assert.equal(prior.id, 'cmp_1')
  assert(body.input.some(item => item.type === 'function_call_output'))
  const n = prior ? 2 : 1
  log({ endpoint: 'compact', n, session: headers.get('session-id') })
  const output = [windowFor(0)[0], ...windowFor(n)]
  const response = { id: 'resp_compact_' + n, model: body.model, status: 'completed', output,
    usage: { input_tokens: 12000, input_tokens_details: { cached_tokens: 9000 }, output_tokens: 500, total_tokens: 12500 } }
  return sse([
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    ...output.flatMap((item, output_index) => [
      { type: 'response.output_item.added', output_index, item: { ...item, content: [] } },
      { type: 'response.output_item.done', output_index, item },
    ]),
    { type: 'response.completed', response },
  ])
}

function stream(body, headers) {
  const id = 'msg_test'
  const tools = body.tools ?? body.input.find(item => item.type === 'additional_tools')?.tools
  const history = JSON.stringify(body.input)
  const [policy] = body.context_management
  assert.equal(policy.type, 'compaction')
  if (policy.compact_threshold === 1024) return compact(body, headers)
  assert(policy.compact_threshold > 1024 && policy.compact_threshold < 239232)
  if (tools?.length && history.includes('Inline remote probe')) {
    assert(!history.includes('cmp_inline'), 'Stale input resent with compacted history')
    const events = toolRequest({ id: 'resp_inline', model: body.model, status: 'completed',
      usage: { input_tokens: 240000, output_tokens: 12, total_tokens: 240012 } },
    'call_after_compact', 'vulcan_tools_call', JSON.stringify({ name: 'image_gen', type: 'help', params: {} }))
    const marker = { type: 'compaction', id: 'cmp_inline', encrypted_content: 'sealed-inline' }
    for (const item of events) if ('output_index' in item) item.output_index++
    events.splice(1, 0, { type: 'response.output_item.done', output_index: 0, item: marker })
    events.at(-1).response.output.unshift(marker)
    log({ endpoint: 'inline', threshold: policy.compact_threshold })
    return sse(events)
  }
  const recovered = tools?.length && history.includes('cmp_inline')
  if (recovered) {
    assert.equal(headers.get('x-codex-turn-state'), history.includes('Probe after restart') ? null : 'fixture-state')
    assert(!history.includes('OpenVulcan overflow') && !history.includes('cmp_2'))
    assert.deepEqual(body.input.filter(i => i.call_id === 'call_after_compact').map(i => i.type),
      ['function_call', 'function_call_output'])
    log({ endpoint: 'inline-result', restart: history.includes('Probe after restart') })
  }
  const retry = tools?.length && history.includes('OpenVulcan overflow')
  if (retry && !history.includes('opaque-fixture-2')) {
    log({ endpoint: 'overflow' })
    return Response.json({ error: { code: 'context_length_exceeded', type: 'invalid_request_error',
      message: 'This model\'s maximum context length is 272000 tokens. However, your messages resulted in 272100 tokens.' } }, { status: 400 })
  }
  if (retry) {
    assert(!history.includes('opaque-fixture-1'))
    assert(!history.includes('call_disabled_'))
    log({ endpoint: 'overflow-recovered' })
  } else if (tools?.length && history.includes('OpenVulcan integration disabled')) {
    const at = body.input.findIndex(item => item.type === 'compaction')
    assert(at > 0, 'Missing restored compacted window')
    assert.deepEqual(body.input.slice(at, at + 2), windowFor(1))
    assert(!history.includes('opaque-fixture-0'))
    assert(!history.includes('call_full_'))
    log({ endpoint: 'restored-window', session: headers.get('session-id'), turn: headers.get('x-codex-turn-state') })
  }
  const completion = recovered ? (history.includes('Probe after restart') ? 'Inline restart verified' : 'Inline verified')
    : retry ? 'Overflow recovery completed' : history.includes('OpenVulcan integration disabled') ? 'Disabled model checked'
    : history.includes('OpenVulcan integration full') ? 'Full access completed' : 'Plan stream accepted'
  const text = tools?.length ? completion : 'Fixture title'
  const item = { id, role: 'assistant', type: 'message', status: 'completed',
    content: [{ type: 'output_text', text, annotations: [] }] }
  const response = { id: 'resp_test', model: body.model, status: 'completed', output: [item],
    usage: { input_tokens: 40, output_tokens: 4, total_tokens: 44 } }
  assert(!('context_window' in body) && !('max_context_window' in body) && !('contextWindow' in body))
  assert.equal(body.store, false)
  assert.equal(body.stream, true)
  assert.equal(body.model, 'gpt-6.3-astra')
  assert(Array.isArray(body.input))
  for (const key of ['temperature', 'prompt_cache_options', 'max_output_tokens', 'prompt_cache_retention']) {
    assert(!(key in body))
  }
  assert(!body.input.some(input => input.type === 'configuration_update'))
  const main = JSON.stringify(body.input).includes('OpenVulcan integration') && !!tools?.length
  log({ endpoint: 'summary', model: body.model, roles: body.input.map(m => m.role ?? m.type), fields: Object.keys(body),
    session: !!headers.get('session-id'), tools: tools?.length, prompt: JSON.stringify(body.input).includes('OpenVulcan integration') })
  if (main) {
    assert(headers.get('session-id'))
    assert.equal(body.prompt_cache_key, headers.get('session-id'))
  }
  log({ endpoint: 'responses', main, stream: body.stream, store: body.store, model: body.model })
  const events = (main && imageTurn(body, tools, response, log)) || [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', content: [] } },
    { type: 'response.content_part.added', item_id: id, content_index: 0, output_index: 0,
      part: { type: 'output_text', text: '', annotations: [] } },
    { type: 'response.output_text.delta', item_id: id, output_index: 0, content_index: 0, delta: text },
    { type: 'response.output_item.done', item, output_index: 0 },
    { type: 'response.completed', response },
  ]
  if (recovered && history.includes('Probe after restart')) {
    const marker = { type: 'compaction', id: 'cmp_final', encrypted_content: 'sealed-final' }
    events.splice(-1, 0, { type: 'response.output_item.done', output_index: 1, item: marker })
    events.at(-1).response.output.push(marker)
  }
  return sse(events)
}

function sse(events) {
  return new Response(events.map((e, sequence_number) =>
    'event: ' + e.type + '\ndata: ' + JSON.stringify({ ...e, sequence_number }) + '\n\n').join(''),
    { headers: { 'content-type': 'text/event-stream', 'x-codex-turn-state': 'fixture-state' } })
}

globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (url === 'https://account.minimax.io/oauth2/device/code') {
    const request = new Request(input, init)
    const params = new URLSearchParams(await request.text())
    assert.equal(params.get('code_challenge_method'), 'S256')
    return Response.json({ user_code: 'OV-FIXTURE', state: params.get('state'), interval: 2800,
      verification_uri: 'https://platform.minimax.io/test', expired_in: Date.now() + 60000 })
  }
  if (url === 'https://account.minimax.io/oauth2/token') {
    return Response.json({ status: 'success', access_token: 'temporary-grant', refresh_token: 'no-export',
      resource_url: 'https://api.minimax.io', expired_in: Date.now() + 3600000 })
  }
  if (url === 'https://api.minimax.io/v1/token_plan/remains') {
    const request = new Request(input, init)
    assert.equal(request.headers.get('authorization'), 'Bearer temporary-grant')
    return Response.json({ base_resp: { status_code: 0 }, model_remains: [{
      model_name: 'MiniMax-M2.7', end_time: Date.now() + 9000000, current_interval_total_count: 100,
      current_interval_usage_count: 83, current_weekly_total_count: 2000, current_weekly_usage_count: 1300,
    }] })
  }
  if (url === 'https://api.minimaxi.com/v1/token_plan/remains') {
    const request = new Request(input, init)
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-mini-cn')
    assert.equal(request.redirect, 'error')
    log({ endpoint: 'minimax-usage' })
    return Response.json({ base_resp: { status_code: 0 }, model_remains: [{
      model_name: 'MiniMax-M2.7', end_time: Date.now() + 9000000, weekly_end_time: Date.now() + 86400000,
      current_interval_total_count: 100, current_interval_usage_count: 74,
      current_weekly_total_count: 2000, current_weekly_usage_count: 1300,
    }] })
  }
  if (url === 'https://chatgpt.com/backend-api/wham/usage') {
    const request = new Request(input, init)
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-codex-access')
    assert.equal(request.headers.get('chatgpt-account-id'), 'fixture-codex-id')
    assert.equal(request.redirect, 'error')
    log({ endpoint: 'codex-usage' })
    const now = Math.floor(Date.now() / 1000)
    return Response.json({ plan_type: 'plus', credits: { has_credits: true, unlimited: false, balance: '12.34' },
      rate_limit: {
        primary_window: { limit_window_seconds: 18000, used_percent: 23, reset_at: now + 9000 },
        secondary_window: { limit_window_seconds: 604800, used_percent: 58, reset_at: now + 86400 },
      },
      additional_rate_limits: [{ limit_name: 'Review', rate_limit: { primary_window: { used_percent: 100 } } }],
    })
  }
  if (url.startsWith('https://platform.deepseek.com/')) {
    const reply = biz_data => Response.json({ code: 0, data: { biz_code: 0, biz_data } })
    if (url.endsWith('/auth_init')) {
      const { redirect_uri, state } = JSON.parse(init.body)
      assert.match(redirect_uri, /^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback$/)
      log({ endpoint: 'platform-login', callback: redirect_uri + '?code=test&state=' + state })
      return reply({ authorize_url: 'https://platform.deepseek.com/dsh/authorize', authorize_id: 'demo', expires_in: 120 })
    }
    if (url.endsWith('/auth_exchange')) {
      assert.equal(JSON.parse(init.body).code, 'test')
      return reply({ token: 'test-account-only', authorized_url: 'https://platform.deepseek.com/dsh/authorized' })
    }
    if (url.endsWith('/logout')) return reply({})
    return new Response(null, { status: 404 })
  }
  if (url.startsWith('https://api.deepseek.com/')) {
    const request = new Request(input, init)
    assert.equal(url, 'https://api.deepseek.com/models')
    const account = request.headers.get('x-dsh-auth-token') === 'test-account-only'
    const key = request.headers.get('x-api-key') === 'test-api-only'
    assert.notEqual(account, key)
    log({ endpoint: account ? 'platform-models' : 'api-models' })
    return Response.json({ data: [{ id: 'deepseek-v4-flash' }] })
  }
  if (url.startsWith('https://native-fixture.invalid/')) {
    const request = new Request(input, init)
    const body = await request.json()
    assert.equal(body.model, 'fixture/doc')
    const token = request.headers.get('authorization')
    const who = token === 'Bearer fixture-second' ? 'secondary' : token === 'Bearer local-test-only' ? 'original' : undefined
    assert(who, 'Wrong account credential')
    assert.equal(url, 'https://native-fixture.invalid/v1/chat/completions')
    log({ endpoint: 'native', who })
    const text = 'Reply via ' + who
    const response = { id: 'chatcmpl-test', created: 1000, model: body.model }
    const usage = { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 }
    const message = { role: 'assistant', content: text }
    if (!body.stream) return Response.json({ ...response, object: 'chat.completion', usage,
      choices: [{ index: 0, finish_reason: 'stop', message }] })
    const chunks = [ { delta: message, finish_reason: null }, { delta: {}, finish_reason: 'stop' } ]
    return new Response(chunks.map(chunk => 'data: ' + JSON.stringify({ ...response, object: 'chat.completion.chunk',
      choices: [{ index: 0, ...chunk }], ...(chunk.finish_reason && { usage }) }) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } })
  }
  if (url.startsWith('https://registry.npmjs.org/@openvulcan%2fmodels')) {
    const { index } = JSON.parse(readFileSync(new URL('../packages/model-catalog/builtin.json', import.meta.url)))
    assert.equal(new Headers(init?.headers).has('authorization'), false)
    assert.equal(url, 'https://registry.npmjs.org/@openvulcan%2fmodels/latest')
    if (++catalogChecks === 1) return Response.json({ error: 'Not found' }, { status: 404 })
    const [year, month, day, rev] = index.version.split('.')
    return Response.json({ name: '@openvulcan/models', version: [year, Number(month + day), rev].join('.'),
      openvulcanCatalog: JSON.stringify(index) })
  }
  if (!/^https?:\/\/([^/]+\.)?(openai\.com|chatgpt\.com)(\/|$)/.test(url)) return native(input, init)
  try {
    if (url === issuer + '/api/accounts/oauth/token') return token(init)
    if (url === issuer + '/.well-known/jwks.json') {
      return Response.json({ keys: [{ kid: 'test', ...pair.publicKey.export({ format: 'jwk' }) }] })
    }
    if (url === issuer + '/api/accounts/oauth/revoke') {
      assert.equal(new URLSearchParams(init.body).get('token'), 'rotated')
      log({ endpoint: 'revoke' })
      return new Response(null, { status: 200 })
    }
    const request = new Request(input, init)
    if (url === plan + '/images/generations' || url === plan + '/images/edits') return await imageAPI(request, log)
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-renewed')
    if (url === plan + '/models') {
      log({ endpoint: 'models' })
      return Response.json({ models: [
        { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3 Astra', visibility: 'list',
          context_window: 272000, max_context_window: 872000 },
        { slug: 'gpt-6.2-sol', display_name: 'Hidden model', visibility: 'hide' },
        { slug: 'unknown-route', display_name: 'Unknown route', visibility: 'list' },
      ] })
    }
    if (url === plan + '/responses') return stream(await request.json(), request.headers)
    throw new Error('Unexpected URL')
  } catch (e) {
    log({ endpoint: 'unexpected', reason: e.message.slice(0, 140) })
    return Response.json({ error: { message: 'Unexpected request' } }, { status: 400 })
  }
}
