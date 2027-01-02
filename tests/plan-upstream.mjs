// Loaded only by the matrix's isolated Web process. No fixture endpoint ships in the archive.
// 仅在矩阵独立 Web 测试进程预加载，发行包中没有测试地址或开关。
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import assert from 'node:assert/strict'

import { imageAPI, imageTurn, fixtureCall } from './images-upstream.mjs'
import { qwenFixture } from './qwen-upstream.mjs'

const home = process.env.DSH_HOME
const plan = 'https://api.openai.com/v1'
const issuer = 'https://auth.openai.com'
const client = 'fixture-app'
const native = globalThis.fetch
const log = event => appendFileSync(join(home, 'events.jsonl'), JSON.stringify(event) + '\n')
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
let pair
let catalogChecks = 0
const retry = {}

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
  if (tools?.length && history.includes('Environment integration probe')) {
    assert(!JSON.stringify(body).includes('ov-private-fixture-38'), 'Credential returned to the model')
    assert(!tools.some(tool => tool.name === 'env'))
    const program = tools.some(tool => tool.name === 'run_code')
    if (program) assert(history.includes('tools.vulcan_tools_call'))
    else assert.equal(tools.filter(tool => tool.name === 'vulcan_tools_call').length, 1)
    const results = body.input.filter(x => x.type === 'function_call_output' && x.call_id.startsWith('call_environment_'))
    const next = (name, args) => sse(fixtureCall(tools, { id: 'resp_env_' + results.length, model: body.model,
      status: 'completed', usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 } },
    'call_environment_' + results.length, name, args))
    const call = (type, params = {}) => next('vulcan_tools_call', { name: 'env', type, params })
    if (!results.length) return next('skill', { name: 'openvulcan-environment' })
    if (results.length === 1) {
      assert(results.at(-1).output.includes('vulcan_tools_call'))
      return call('help')
    }
    const step = results.length - 2
    const calls = [
      { action: 'set_session', name: 'OV_REGION', value: 'east' },
      { action: 'request', reason: 'Synthetic credential test', variables: [{ name: 'OV_PRIVATE', description: 'Test only' }] },
      { action: 'list' },
      { action: 'request', reason: 'Decline test', variables: [{ name: 'OV_DECLINE' }] },
    ]
    const output = results.at(-1)?.output ?? ''
    if (step === 0) assert(JSON.parse(output).variables.some(v => v.name === 'TEST_TOKEN' && v.secret && !('value' in v)))
    if (step === 1) assert(output.includes('OV_REGION'))
    if (step === 2) assert(output.includes('Saved'))
    if (step === 3) assert(output.includes('injectedAs') && output.includes('DSH_OV_OV_REGION') && output.includes('east') && output.includes('OV_PRIVATE'))
    if (step === 4) assert(output.includes('Declined'))
    const shell = ['pwsh', 'bash'].find(name => program ? history.includes('tools.' + name) : tools.some(t => t.name === name))
    log({ endpoint: 'environment-step', step, shell, program, masked: output.includes('[redacted]') })
    if (step === 4) {
      assert(shell, 'No local shell tool in environment fixture')
      const command = shell === 'pwsh'
        ? '[Console]::Write($env:OV_PRIVATE); [Console]::Error.Write($env:TEST_TOKEN)'
        : 'printf "%s" "$OV_PRIVATE"; printf "%s" "$TEST_TOKEN" >&2'
      return next(shell, { command, description: 'Output verification' })
    }
    if (step === 5) {
      assert(!output.includes('synthetic-only'))
      assert.equal(output.match(/\[redacted\]/g)?.length, 2, 'Expected both stdout and stderr to be masked')
    }
    if (calls[step]) return calls[step].action === 'list' ? call('help') : call('run', calls[step])
  }
  if (tools?.length && history.includes('Inline remote probe')) {
    assert(!history.includes('cmp_inline'), 'Stale input resent with compacted history')
    const events = fixtureCall(tools, { id: 'resp_inline', model: body.model, status: 'completed',
      usage: { input_tokens: 240000, output_tokens: 12, total_tokens: 240012 } },
    'call_after_compact', 'vulcan_tools_call', { name: 'image_gen', type: 'help', params: {} })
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

let designAttempt = 0
const designDevices = 'https://amr-api.open-design.ai/api/v1/cli/device-authorizations'
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (/^https:\/\/[^/]+\.qianwenai\.com\//.test(url)) return qwenFixture(new URL(url), init)
  if (url === 'https://amr-api.open-design.ai/api/v1/wallet/balance' ||
      url === 'https://amr-api.open-design.ai/api/v1/workspaces/fixture/billing/preflight') {
    const scope = { workspaceId: 'fixture', workspaceMemberId: 'member' }
    if (url.endsWith('/wallet/balance')) return Response.json(scope)
    const window = (durationSeconds, remainingCredits, limitCredits) => ({
      policyId: 'model_limit_policy_' + durationSeconds, durationSeconds, resetMode: 'activity_triggered',
      windowStart: null, resetsAt: new Date(Date.now() + durationSeconds * 500).toISOString(),
      limitCredits, remainingCredits, usedCredits: limitCredits - remainingCredits,
    })
    return Response.json({ ...scope, schemaVersion: 1, modelId: null, balanceUsd: '1.0000',
      codingPlan: { workspaceId: scope.workspaceId, eligible: true, tier: 'go',
        windows: [window(604800, 130376, 150000), window(18000, 49520, 50000)] } })
  }
  if (url === 'https://amr-link.open-design.ai/v1/models') {
    return Response.json({ data: [{ id: 'claude-haiku-5.5', kind: 'chat', enabled: true }] })
  }
  if (url === designDevices) {
    const deviceId = 'design-' + ++designAttempt
    return Response.json({ status: 'pending', deviceId, deviceSecret: 'private-fixture', userCode: 'OV-DESIGN',
      activationUrl: 'https://open-design.ai/cloud/cli/activate?deviceId=' + deviceId + '&userCode=OV-DESIGN',
      expiresAt: new Date(Date.now() + 60000).toISOString(), pollIntervalSeconds: 3 })
  }
  if (url.startsWith(designDevices + '/')) {
    assert.deepEqual(await new Request(input, init).json(), { deviceSecret: 'private-fixture' })
    if (url.endsWith('/design-1/token')) return Response.json({ status: 'pending' })
    if (url.endsWith('/design-2/token')) return Response.json({ status: 'denied' })
    return Response.json({ status: 'approved', user: { id: 'fixture', email: 'fixture@example.invalid' },
      controlKey: 'fixture-wallet', runtimeKey: 'fixture-inference' })
  }
  if (url === 'https://platform.stepfun.com/api/stdhttp/v1/cli-login/init') {
    const request = new Request(input, init)
    assert.equal((await request.json()).profile, 'step_plan')
    return Response.json({ flow_id: 'ov-plan', expires_at: Math.floor(Date.now() / 1000) + 90, poll_interval_sec: 3 })
  }
  if (url === 'https://platform.stepfun.com/api/stdhttp/v1/cli-login/poll/ov-plan') {
    return Response.json({ state: 'ready', credential: { api_key: 'step-fixture-key' } })
  }
  if (url === 'https://opencode.ai/console/api/go/status') {
    assert.match(new Request(input, init).headers.get('authorization'), /^Bearer go-synthetic-(fixture|extra)$/)
    const meter = (limitMicroCents, usedMicroCents) => ({ limitMicroCents, usedMicroCents, resetsAt: null })
    return Response.json({ product: 'go', access: { meters: {
      fiveHour: meter(1200000000, 0), week: meter(3000000000, 2719005079), month: meter(6000000000, 6000000000),
    } } })
  }
  if (url === 'https://api.stepfun.com/step_plan/v1/usage') {
    assert.equal(new Request(input, init).headers.get('authorization'), 'Bearer step-fixture-key')
    return Response.json({ schema_version: 1, observed_at_ms: Date.now(),
      plan: { state: 'known', family: 'token', name: 'Step test plan' }, quota: { state: 'known', allowed: true,
        windows: [], credit_buckets: [{ type: 'subscription', total: '8000000000', remaining: '7513088983' }] } })
  }
  if (url === 'https://api.tavily.com/usage') {
    return Response.json({ account: { current_plan: 'fixture', plan_usage: 20, plan_limit: 100,
      paygo_usage: 2, paygo_limit: null, search_usage: 19, extract_usage: 3 },
    key: { usage: 8, limit: null, search_usage: 5, extract_usage: 3 } })
  }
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
  if (url.startsWith('https://chatgpt.com/backend-api/codex/models?client_version=')) {
    const request = new Request(input, init)
    assert.equal(request.headers.get('authorization'), 'Bearer fixture-codex-access')
    assert.equal(request.headers.get('chatgpt-account-id'), 'fixture-codex-id')
    assert.equal(request.redirect, 'error')
    return Response.json({ models: [{ slug: 'gpt-6.3-astra', visibility: 'list', service_tiers: [{ id: 'priority' }] }] })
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
  if (url === 'https://harness.deepseek.com/api/v0/users/notifications/list') {
    return Response.json({ code: 0, data: { biz_code: 0, biz_data: { notifications: [], next_poll_after: 600 } } })
  }
  if (url.startsWith('https://platform.deepseek.com/')) {
    const reply = biz_data => Response.json({ code: 0, data: { biz_code: 0, biz_data } })
    if (url.endsWith('/users/current') || url.endsWith('/users/get_user_summary')) {
      const token = new Request(input, init).headers.get('x-dsh-auth-token')
      assert.equal(token, 'test-account-only')
      if (url.endsWith('/users/current')) return reply({ email: '', id_profile: { name: 'Platform fixture' } })
      return reply({ normal_wallets: [{ currency: 'CNY', balance: '30.629' }],
        bonus_wallets: [{ currency: 'USD', balance: '0.009' }] })
    }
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
    return Response.json({ data: [{ id: 'deepseek-flash', api_capabilities: { anthropic_messages: {} } }] })
  }
  if (url === 'https://native-fixture.invalid/v1/lookup') {
    const request = new Request(input, init)
    assert.equal(request.headers.get('authorization'), 'Bearer local-test-only')
    assert.deepEqual(await request.json(), { model: 'demo-lookup', query: 'Media fixture' })
    log({ endpoint: 'local-lookup' })
    return Response.json({ probe: true })
  }
  if (url.startsWith('https://native-fixture.invalid/')) {
    const request = new Request(input, init)
    const body = await request.json()
    assert(['fixture/doc', 'fixture/exhausted'].includes(body.model))
    const token = request.headers.get('authorization')
    const who = token === 'Bearer fixture-second' ? 'secondary' : token === 'Bearer local-test-only' ? 'original' : undefined
    assert(who, 'Wrong account credential')
    assert.equal(url, 'https://native-fixture.invalid/v1/chat/completions')
    const chat = body.tools?.length > 0
    log({ endpoint: 'native', who, chat, output: body.max_completion_tokens ?? body.max_tokens, effort: body.reasoning_effort })
    if (JSON.stringify(body.messages).includes('HOME_MATRIX')) {
      const input = body.messages.map(m => typeof m.content === 'string' ? m.content :
        Array.isArray(m.content) ? m.content.map(c => c.text).join('') : '').join('\n')
      log({ endpoint:'home-bot', tools:(body.tools??[]).map(t=>t.function?.name),
        automationChanges: ['create','update','pause','resume','delete'].every(action => input.includes('"action":"' + action + '"')) &&
          !input.includes('Matrix reminder') && !input.includes('Matrix test') })
    }
    if (JSON.stringify(body.messages).includes('Review the local fixture and report.')) {
      log({endpoint:'collaboration',tools:(body.tools??[]).map(t=>t.function?.name)})
    }
    if (JSON.stringify(body.messages).includes('Check approved skill in the isolated checkout.')) {
      log({endpoint:'collaboration-isolated',skills:JSON.stringify(body.messages).match(/ov-[0-9a-f]{8}-[0-9a-f-]{27}/g)??[]})
    }
    const probe=JSON.stringify(body.messages).includes('Collaboration coordinator probe')
    let teamCall,teamResult
    const messages = JSON.stringify(body.messages)
    if (messages.includes('Private test') || messages.includes('@Helper Group test')) {
      log({endpoint:'member-automations', privateRoom:messages.includes('Private test'),
        updated:messages.includes('automationUpdates'), leaked:messages.includes('Private instruction')})
    }
    const coordinator = body.tools?.some(t => t.function?.name === 'ovbot_task')
    const step = body.messages.findLast(m => m.role === 'user' && /TEST_(?:ACCESS|SWITCH)_/.test(JSON.stringify(m.content)))
    const probeStep = JSON.stringify(step ?? '').match(/TEST_SWITCH_(START|RETRY|HANDOFF)/)?.[1]
    if (!coordinator && messages.includes('RETRY_WORKER_INITIAL')) {
      const continued = messages.includes('RETRY_WORKER_RESUME')
      log({ endpoint: 'retry-worker', model: body.model, continued })
      if (body.model === 'fixture/exhausted') return Response.json({
        error: { message: 'You have no credits remaining', code: 'insufficient_quota' }
      }, { status: 402 })
      teamResult = continued ? 'Recovered project context' : 'Missing retry instructions'
    }
    if (!coordinator && messages.includes('MEMBER_WORKER_BRIEF')) {
      log({ endpoint: 'member-worker' })
      teamResult = 'MEMBER_WORKER_COMPLETE'
    }
    if (messages.includes('SIDE_CONTEXT_NEXT')) {
      assert(!chat && messages.includes('SIDE_CONTEXT_START') && messages.includes('First context answer'))
      teamResult = 'Follow-up context answer'
    } else if (messages.includes('SIDE_CONTEXT_START')) {
      assert(!chat && messages.includes('TEST_CONTEXT_FEEDBACK') && !messages.includes('SIDE_QUESTION_FIXTURE'))
      teamResult = 'First context answer'
    } else if (messages.includes('SIDE_QUESTION_FIXTURE')) {
      assert(!chat && !messages.includes('TEST_CONTEXT_FEEDBACK'))
      teamResult = 'Side question isolated'
    } else if (coordinator && messages.includes('TEST_AFTER_SIDE')) {
      assert(!messages.includes('Side question isolated') && !messages.includes('SIDE_CONTEXT_'))
      teamResult = 'Side history isolated'
    } else if (coordinator && messages.includes('TEST_CONTEXT_FEEDBACK')) {
      teamResult = 'Context feedback received'
    } else if (coordinator && messages.includes('MEMBER_WORKER_BRIEF') && !body.tools.some(t => t.function?.name === 'ovbot_crew')) {
      assert(messages.includes('MEMBER_WORKER_COMPLETE'))
      teamCall = { index: 0, id: 'member_report', type: 'function', function: {
        name: 'ovbot_task', arguments: JSON.stringify({action:'finish',reply:'MEMBER_WORKER_COMPLETE'}) } }
    } else if (coordinator && probeStep === 'HANDOFF' && !retry.handed) {
      const reply = body.messages.at(-1)
      const result = reply.role === 'tool' ? JSON.parse(typeof reply.content === 'string' ? reply.content : reply.content[0].text) : null
      const send = (action, extra) => {
        teamCall = { index: 0, id: 'handoff_' + action, type: 'function', function: {
          name: 'ovbot_crew', arguments: JSON.stringify({ action, name: 'Helper', ...extra }) } }
      }
      if (!result) send('ask', { question: 'MEMBER_ADVICE_QUESTION' })
      else if (result.error) {
        log({ endpoint: 'member-error', error: result.error })
        teamResult = 'Member rejected'
      } else if (result.text) {
        assert.equal(result.text, 'Reply via original')
        send('grant', { workspace: retry.workspace })
      } else if (result.granted) {
        assert(result.added)
        send('assign', { workspace: retry.workspace, brief: 'MEMBER_WORKER_BRIEF' })
      } else {
        assert(result.taskId && result.reportsTo === 'Helper')
        log({ endpoint:'member-assigned', task:result.taskId })
        retry.handed = true
        teamResult = 'Member accepted'
      }
    } else if (coordinator && probeStep === 'HANDOFF') {
      teamResult = 'Member already assigned'
    } else if (coordinator && probeStep === 'RETRY' && retry.done) {
      teamResult = 'Review complete'
    } else if (coordinator && probeStep) {
      const reply = body.messages.at(-1)
      const result = reply.role === 'tool' ? JSON.parse(typeof reply.content === 'string' ? reply.content : reply.content[0].text) : null
      const send = args => {
        teamCall = { index: 0, id: 'retry_' + args.action, type: 'function',
          function: { name: 'ovbot_task', arguments: JSON.stringify(args) } }
      }
      if (result?.error) {
        log({ endpoint: 'retry-failed', error: result.error })
        teamResult = 'Rejected retry'
      } else if (probeStep === 'START') {
        if (!result) send({ action: 'list' })
        else if (result.workspaces) {
          retry.workspace = result.workspaces[0].id
          send({ action: 'start', key: 'retry-job' })
        } else if (result.id) {
          retry.taskId = result.id
          send({ action: 'delegate', taskId: retry.taskId, workspace: retry.workspace, key: 'first',
            title: 'Recovery probe', brief: 'RETRY_WORKER_INITIAL', provider: 'ov-fixture', model: 'fixture/exhausted' })
        } else {
          retry.sessionId = result.sessionId
          log({ endpoint: 'retry-created', sessionId: retry.sessionId })
          teamResult = 'Worker started'
        }
      } else if (!result) {
        send({ action: 'continue', taskId: retry.taskId, sessionId: retry.sessionId,
          brief: 'RETRY_WORKER_RESUME', provider: 'ov-fixture', model: 'fixture/doc' })
      } else {
        retry.done = true
        log({ endpoint: 'retry-continued', sessionId: result.sessionId, model: result.execution?.model })
        teamResult = 'Worker continued'
      }
    } else if (coordinator) {
      const last = body.messages.findLast(m => m.role === 'user' && JSON.stringify(m.content).includes('TEST_ACCESS_'))
      const phase = JSON.stringify(last ?? '').match(/TEST_ACCESS_(before|allowed|revoked)/)?.[1]
      if (phase && phase !== 'allowed') {
        assert(!body.tools.some(t => t.function?.name === 'ovbot_sessions'))
        if (phase === 'revoked') {
          assert(!JSON.stringify(body.messages).includes('TEST_ACCESS_allowed'))
          assert(!JSON.stringify(body.messages).includes('ORDINARY_HISTORY_PROBE'))
        }
        teamResult = 'Listed ' + phase + ' 0' + (phase === 'before' ? '\n\n[FILE_PROBE](missing.ts#L20-L32)' : '')
      } else if (phase) {
        assert(body.tools.some(t => t.function?.name === 'ovbot_sessions'))
        const reply = body.messages.at(-1)
        if (reply.role === 'tool') {
          const data = JSON.parse(typeof reply.content === 'string' ? reply.content : reply.content[0].text)
          log({endpoint:'session-probe',phase,count:data.sessions?.length,error:data.error,read:!!data.messages})
          if (data.sessions?.length) {
            teamCall = {index:0,id:'read_chat',type:'function',function:{name:'ovbot_sessions',
              arguments:JSON.stringify({action:'read',sessionId:data.sessions[0].sessionId})}}
          } else {
              assert(data.messages?.some(m => m.role === 'user' && m.text.includes('ORDINARY_HISTORY_PROBE')))
              assert(data.messages?.some(m => m.role === 'assistant' && m.text.includes('Reply via original')))
            teamResult = 'Listed ' + phase + ' ' + (data.messages ? 1 : 0)
          }
        } else {
          teamCall = {index:0,id:'call_'+phase,type:'function',function:{name:'ovbot_sessions',arguments:JSON.stringify({action:'list'})}}
        }
      }
    }
    if(body.tools?.some(t=>t.function?.name==='openvulcan_team')){
      const u=body.messages.findLast(m=>m.role==='user')
      const context=JSON.parse(typeof u.content==='string'?u.content:u.content[0].text)
      const job=context.tasks[0]
      log({endpoint:'assistant',goal:context.goal,role:body.messages.at(-1).role,status:job?.status})
      if(context.goal==='BOT_MATRIX'){
        if(body.messages.at(-1).role==='tool'){
          assert(!body.messages.at(-1).content.includes('"error"'))
          teamResult=job?'Verified and reported':'Delegated to worker'
        }else{
          const args=job?{action:'accept',id:job.id}:{action:'delegate',workspace:context.workspaces[0].id,roleId:context.workers[0].id,key:'matrix',title:'Autonomous assignment',text:'Inspect the fixture independently.'}
          teamCall={index:0,id:'call_'+args.action,type:'function',function:{name:'openvulcan_team',arguments:JSON.stringify(args)}}
        }
      }
    }
    const text = teamResult??(probe ? (body.tools?.some(t=>t.function?.name==='openvulcan_tasks')?'Coordinator visible':'Coordinator unavailable') : 'Reply via ' + who)
    if (JSON.stringify(body.messages).includes('Fail notification fixture')) {
      return Response.json({ error: { message: 'Private fixture failure' } }, { status: 400 })
    }
    const response = { id: 'chatcmpl-test', created: 1000, model: body.model }
    const usage = { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 }
    const message = teamCall?{role:'assistant',tool_calls:[teamCall]}:{ role: 'assistant', content: text }
    if (!body.stream) return Response.json({ ...response, object: 'chat.completion', usage,
      choices: [{ index: 0, finish_reason: 'stop', message }] })
    const chunks = [ { delta: message, finish_reason: null }, { delta: {}, finish_reason: teamCall?'tool_calls':'stop' } ]
    return new Response(chunks.map(chunk => 'data: ' + JSON.stringify({ ...response, object: 'chat.completion.chunk',
      choices: [{ index: 0, ...chunk }], ...(chunk.finish_reason && { usage }) }) + '\n\n').join('') + 'data: [DONE]\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } })
  }
  if (url.startsWith('https://registry.npmjs.org/openvulcan-models')) {
    const { index } = JSON.parse(readFileSync(new URL('../packages/model-catalog/builtin.json', import.meta.url)))
    assert.equal(new Headers(init?.headers).has('authorization'), false)
    assert.equal(url, 'https://registry.npmjs.org/openvulcan-models/latest')
    if (++catalogChecks === 1) return Response.json({ error: 'Not found' }, { status: 404 })
    const [year, month, day, rev] = index.version.split('.')
    return Response.json({ name: 'openvulcan-models', version: [year, Number(month + day), rev].join('.'),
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
          service_tiers: [{ id: 'priority' }, { id: 'ultrafast' }],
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
