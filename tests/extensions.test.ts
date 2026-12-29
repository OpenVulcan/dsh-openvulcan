import assert from 'node:assert/strict'
import { seedCatalog } from './seed-catalog.ts'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { WebRuntime } from '@deepseek-ai/dsh-web'
import SpeechToText, { SpeechTranscriptionError } from '@deepseek-ai/dsh-experimental-speech-to-text'
import TextToSpeech from '@deepseek-ai/dsh-text-to-speech'
import { openAIRecognizer, transcriptionLimit } from '../packages/extensions/openai.ts'
import { miniMaxSearch } from '../packages/extensions/search.ts'
import { miniMaxSpeaker } from '../packages/extensions/speech.ts'
import { installNativeExtensions } from '../packages/extensions/index.ts'
import { add } from '../packages/accounts/store.ts'
import { sources } from '../packages/accounts/native.ts'

function wave() {
  const audio = Buffer.alloc(32044)
  audio.write('RIFF', 0); audio.writeUInt32LE(audio.length - 8, 4); audio.write('WAVEfmt ', 8)
  audio.writeUInt32LE(16, 16); audio.writeUInt16LE(1, 20); audio.writeUInt16LE(1, 22)
  audio.writeUInt32LE(16000, 24); audio.writeUInt32LE(32000, 28); audio.writeUInt16LE(2, 32)
  audio.writeUInt16LE(16, 34); audio.write('data', 36); audio.writeUInt32LE(audio.length - 44, 40)
  return audio
}
const caller = () => new AbortController().signal
const json = (value: unknown) => Response.json(value)

test('native web search sends only the exact query and bounds portable citation results', async t => {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(WebRuntime, { searchProvider: 'openvulcan-search' })
  const request: typeof fetch = async (url, options) => {
    assert.equal(url, 'https://api.minimaxi.com/v1/coding_plan/search')
    assert.equal(options?.redirect, 'error')
    assert.equal(options?.method, 'POST')
    assert.deepEqual(JSON.parse(String(options?.body)), { q: 'exact query' })
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer fixture-only')
    return json({ base_resp: { status_code: 0 }, organic: [
      { title: 'First', link: 'https://example.com/first', snippet: 'first excerpt' },
      { title: 'Second', link: 'https://example.com/second' },
    ] })
  }
  ctx.web.registerSearchProvider(miniMaxSearch('openvulcan-search', 'MiniMax',
    async () => ({ origin: 'https://api.minimaxi.com', key: 'fixture-only' }), () => true, request))
  const result = await ctx.web.search({ query: 'exact query', maxResults: 1 }, caller())
  assert.deepEqual(result, { sources: [{ title: 'First', url: 'https://example.com/first', snippet: 'first excerpt' }], truncated: true })
  assert.equal(JSON.stringify(ctx.web.listProviders()).includes('fixture-only'), false)
})

test('search rejects disabled, cancelled, malformed and overlong provider data without exposing keys', async () => {
  let requests = 0
  let active = false
  const provider = miniMaxSearch('search', 'MiniMax', async () => ({ origin: 'https://api.minimax.io', key: 'do-not-expose' }),
    () => active, async () => { requests++; return json({ base_resp: { status_code: 1004, status_msg: 'do-not-expose' } }) })
  await assert.rejects(provider.search({ query: 'q' }), { code: 'WEB_PROVIDER_UNAVAILABLE' })
  active = true
  await assert.rejects(provider.search({ query: 'q' }, AbortSignal.abort()))
  assert.equal(requests, 0)
  await assert.rejects(provider.search({ query: 'q' }), error => error instanceof Error && !error.message.includes('do-not-expose'))
  const oversized = miniMaxSearch('other', 'MiniMax', async () => ({ origin: 'https://api.minimax.io', key: 'fixture' }),
    () => true, async () => new Response('x'.repeat(512 * 1024 + 1)))
  await assert.rejects(oversized.search({ query: 'q' }), { code: 'WEB_SEARCH_FAILED' })
  const badSource = miniMaxSearch('other', 'MiniMax', async () => ({ origin: 'https://api.minimax.io', key: 'fixture' }),
    () => true, async () => json({ base_resp: { status_code: 0 }, organic: [{ link: 'javascript:alert(1)' }] }))
  await assert.rejects(badSource.search({ query: 'q' }), { code: 'WEB_SEARCH_FAILED' })
})

test('OpenAI transcription works through the native registry and preserves WAV bytes', async t => {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SpeechToText, { defaultProvider: 'existing', language: 'auto' })
  const audio = wave()
  const provider = openAIRecognizer('gpt-transcribe', async () => 'fixture-key', () => true, async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions')
    assert.equal(new Headers(options?.headers).get('Authorization'), 'Bearer fixture-key')
    const body = Buffer.from(options?.body as Uint8Array)
    assert(body.includes(audio))
    assert(body.includes(Buffer.from('name="languages[]"')))
    assert(body.includes(Buffer.from('gpt-transcribe')))
    assert.equal(options?.redirect, 'error')
    return json({ text: 'Recognized draft', languages: [{ code: 'zh' }] })
  })
  const remove = ctx.speechToText.register(provider)
  assert.equal(ctx.speechToText.snapshot().selection.providerId, 'existing')
  const spec = ctx.speechToText.resolve({ audio, providerId: provider.info.id, language: 'zh' })
  const result = await ctx.speechToText.transcribe(spec, caller())
  assert.equal(result.text, 'Recognized draft')
  assert.equal(result.audioSeconds, 1)
  assert(result.inferenceSeconds >= 0)
  await remove()
  await assert.rejects(ctx.speechToText.transcribe(spec, caller()))
})

test('OpenAI transcription validates input and enablement before requesting a key or uploading', async () => {
  let keys = 0, requests = 0, active = false
  const provider = openAIRecognizer('gpt-transcribe', async () => { keys++; return 'fixture' }, () => active,
    async () => { requests++; return json({ text: '' }) })
  await assert.rejects(provider.transcribe({ audio: wave(), language: 'auto' }, caller()), { code: 'service-unavailable' })
  active = true
  for (const audio of [new Uint8Array(), Buffer.alloc(transcriptionLimit + 1), Buffer.from('not a wave')]) {
    await assert.rejects(provider.transcribe({ audio, language: 'auto' }, caller()), { code: 'invalid-audio' })
  }
  await assert.rejects(provider.transcribe({ audio: wave(), language: 'auto' }, AbortSignal.abort()))
  assert.equal(keys, 0)
  assert.equal(requests, 0)
})

test('OpenAI transcription classifies authentication failures and contains upstream diagnostics', async () => {
  const provider = openAIRecognizer('gpt-transcribe', async () => 'fixture-private', () => true,
    async () => new Response('fixture-private recording contents', { status: 401 }))
  await assert.rejects(provider.transcribe({ audio: wave(), language: 'auto' }, caller()),
    error => error instanceof SpeechTranscriptionError && error.code === 'api-key-invalid' && !error.message.includes('fixture-private'))
})

test('withdrawing a native recognizer cancels its upload and prevents reusing a resolved request', async t => {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(SpeechToText, { defaultProvider: 'existing', language: 'auto' })
  let reached!: () => void
  const admitted = new Promise<void>(resolve => { reached = resolve })
  let cancelled = false
  const provider = openAIRecognizer('gpt-transcribe', async () => 'fixture', () => true, async (_url, options) => {
    reached()
    return new Promise((_resolve, reject) => {
      options!.signal!.addEventListener('abort', () => { cancelled = true; reject(options!.signal!.reason) }, { once: true })
    })
  })
  const remove = ctx.speechToText.register(provider)
  const spec = ctx.speechToText.resolve({ audio: wave(), providerId: provider.info.id })
  const result = ctx.speechToText.transcribe(spec, caller())
  void result.catch(() => {})
  await admitted
  await remove()
  await assert.rejects(result)
  assert.equal(cancelled, true)
  await assert.rejects(ctx.speechToText.transcribe(spec, caller()))
})

test('MiniMax speech feeds native playback PCM and leaves its selected provider unchanged', async t => {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  await ctx.plugin(TextToSpeech, { defaultProvider: 'existing' })
  const data = new Uint8Array([0, 1, 2, 3])
  const speaker = miniMaxSpeaker('fixture-speaker', 'MiniMax', ['female-shaonv'], () => true, async (text, voice) => {
    assert.equal(text, 'Read this')
    assert.equal(voice, 'female-shaonv')
    return { data, mimeType: 'audio/pcm' }
  })
  const dispose = ctx.textToSpeech.register(speaker)
  const snapshot = ctx.textToSpeech.snapshot()
  assert.equal(snapshot.selected, 'existing')
  assert.deepEqual(snapshot.providers[0]?.audio, { encoding: 'pcm-s16le', sampleRate: 32000 })
  const output = await Array.fromAsync(speaker.synthesize({ text: 'Read this', voice: 'female-shaonv' }, caller()))
  assert.deepEqual(output, [data])
  await dispose()
  assert.equal(ctx.textToSpeech.snapshot().providers.length, 0)
})

test('native speech refuses unsupported voices and rejects encoded audio masquerading as PCM', async () => {
  let calls = 0
  const speaker = miniMaxSpeaker('speaker', 'MiniMax', ['female-shaonv'], () => true, async () => {
    calls++; return { data: new Uint8Array([1, 2]), mimeType: 'audio/mpeg' }
  })
  await assert.rejects(Array.fromAsync(speaker.synthesize({ text: 'hi', voice: 'other' }, caller())), { code: 'text-rejected' })
  assert.equal(calls, 0)
  await assert.rejects(Array.fromAsync(speaker.synthesize({ text: 'hi', voice: 'female-shaonv' }, caller())), { code: 'service-error' })
})

test('native transcription registers only enabled configured models and withdraws after disable', async t => {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  ctx.provide('llm', { listConfigurableProviders: () => [{ provider: 'openai', declared: false, defaultBaseURL: 'https://api.openai.com/v1',
    settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'openai'], nativeAuth: { env: ['OPENAI_API_KEY'] } }] })
  ctx.provide('settings', { describe: () => [{ ns: 'llm-pi-ai', value: { providers: {} } }] })
  const records = new Map()
  ctx.provide('credentials', {
    listRecords: async () => [...records.keys()].map(key => ({ key })),
    readRecord: async (id: string) => records.get(id),
    modifyRecord: async (id: string, update: Function) => { records.set(id, await update(records.get(id))) },
    describeRecord: async () => ({ configured: true, kind: 'api-key' }),
  })
  await ctx.plugin(SpeechToText, { defaultProvider: 'existing', language: 'auto' })
  const flags: Record<string, boolean> = {}
  const refresh = installNativeExtensions(ctx, seedCatalog(), () => flags)
  await refresh()
  assert.equal(ctx.speechToText.snapshot().providers.length, 0)
  flags['openai/media/transcribe/gpt-transcribe'] = true
  await refresh()
  assert.equal(ctx.speechToText.snapshot().providers[0]?.id, 'openvulcan/openai/transcribe/gpt-transcribe')
  const openai = sources(ctx).find(s => s.id === 'openai')!
  const extra = await add(ctx.credentials, 'openai', openai.binding, 'Studio', { type: 'api_key', key: 'test-extra' })
  await refresh()
  assert(ctx.speechToText.snapshot().providers.some(p => p.id.endsWith('/' + extra.id) && p.name.includes('Studio')))
  assert.equal(ctx.speechToText.snapshot().providers.length, 2)
  records.clear()
  await refresh()
  assert.equal(ctx.speechToText.snapshot().providers.length, 1)
  flags['openai/media/transcribe/gpt-transcribe'] = false
  await refresh()
  assert.equal(ctx.speechToText.snapshot().providers.length, 0)
  assert.equal(ctx.speechToText.snapshot().selection.providerId, 'existing')
})

test('Token Plan speech binds a regional account and withdraws native services on disable or endpoint change', async t => {
  const provider = 'qwen-token-plan-individual'
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  const profile: Record<string, string> = { apiKeyEnv: 'TOKEN_PLAN_TEST' }
  ctx.provide('llm', { listConfigurableProviders: () => [{ provider, declared: false, displayName: 'Test',
    settingsNs: 'pi', settingsPath: ['providers', provider] }] })
  ctx.provide('settings', { describe: () => [{ ns: 'pi', value: { providers: { [provider]: profile } } }] })
  ctx.provide('credentials', {
    listRecords: async () => [], readRecord: async () => undefined,
    describe: async (ref: string) => ({ configured: ref === 'TOKEN_PLAN_TEST' }),
    resolve: async () => ({ value: 'test-token-plan' }),
  })
  await ctx.plugin(TextToSpeech, { defaultProvider: 'existing' })
  await ctx.plugin(SpeechToText, { defaultProvider: 'existing', language: 'auto' })
  const flags: Record<string, boolean> = {}
  const refresh = installNativeExtensions(ctx, seedCatalog(), () => flags)
  const speech = provider + '/media/speech/qwen-audio-3.0-tts-plus'
  const recognize = provider + '/media/transcribe/qwen-audio-3.0-asr-flash'
  flags[provider + '/media/video_gen/happywan'] = true
  await refresh()
  assert(!ctx.speechToText.snapshot().providers.length)
  flags[recognize] = flags[speech] = true
  await refresh()
  const recognizer = ctx.speechToText.snapshot().providers.find(p => p.id.endsWith('/' + provider))
  assert(recognizer)
  assert.equal(ctx.speechToText.snapshot().selection.providerId, 'existing')
  assert.equal(ctx.textToSpeech.snapshot().providers.length, 1)
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'https://token-plan.ap-southeast-1.maas.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation')
    const req = new Request(url, options)
    assert.equal(req.headers.get('authorization'), 'Bearer test-token-plan')
    assert.equal(req.redirect, 'error')
    const body = await req.json()
    assert.deepEqual(body.parameters, { format: 'wav', language_hints: ['zh'] })
    assert.equal(body.input.messages[0].content[0].input_audio.data, 'data:audio/wav;base64,' + wave().toString('base64'))
    return Response.json({ output: { text: 'result' } })
  })
  const spec = ctx.speechToText.resolve({ audio: wave(), providerId: recognizer.id, language: 'zh' })
  assert.equal((await ctx.speechToText.transcribe(spec, caller())).text, 'result')
  flags[speech] = false
  await refresh()
  assert(!ctx.textToSpeech.snapshot().providers.length)
  profile.baseURL = 'https://example.com/compatible-mode/v1'
  await assert.rejects(ctx.speechToText.transcribe(spec, caller()))
  await refresh()
  assert(!ctx.speechToText.snapshot().providers.length)
})

test('Step native speech and transcription are scoped to an enabled account and never change DSH defaults', async t => {
  const { add, remove } = await import('../packages/accounts/store.ts')
  const { sources } = await import('../packages/accounts/native.ts')
  const seed = seedCatalog()
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  const records = new Map()
  ctx.provide('llm', { listConfigurableProviders: () => [] })
  ctx.provide('settings', { describe: () => [] })
  ctx.provide('credentials', {
    listRecords: async () => Array.from(records.keys(), key => ({ key })),
    readRecord: async (id: string) => records.get(id),
    modifyRecord: async (id: string, update: (old: unknown) => Promise<unknown>) => {
      const row = await update(records.get(id))
      records.set(id, row)
      return row
    },
    deleteRecord: async (id: string) => { records.delete(id) },
  })
  await ctx.plugin(TextToSpeech, { defaultProvider: 'existing' })
  await ctx.plugin(SpeechToText, { defaultProvider: 'existing', language: 'auto' })
  const provider = 'stepfun-plan-global'
  const source = sources(ctx, seed).find(s => s.id === provider)!
  const flags: Record<string, boolean> = {}
  const refresh = installNativeExtensions(ctx, seed, () => flags)
  await assert.rejects(add(ctx.credentials, provider, source.binding, 'not logged in'))
  const row = await add(ctx.credentials, provider, source.binding, 'Work', { type: 'api_key', key: 'test-step' })
  await refresh()
  assert(!ctx.textToSpeech.snapshot().providers.length)
  const speech = provider + '/media/speech/stepaudio-2.5-tts'
  flags[speech] = flags[provider + '/media/transcribe/stepaudio-2.5-asr'] = true
  await refresh()
  const speaker = ctx.textToSpeech.snapshot().providers.find(p => p.id.endsWith(row.id))
  const recognizer = ctx.speechToText.snapshot().providers.find(p => p.id.endsWith(row.id))
  assert(speaker && recognizer)
  assert.equal(ctx.textToSpeech.snapshot().selected, 'existing')
  assert.equal(ctx.speechToText.snapshot().selection.providerId, 'existing')
  let calls = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://api.stepfun.ai/step_plan/v1/audio/asr/sse')
    const req = new Request(url, init)
    assert.equal(req.headers.get('authorization'), 'Bearer test-step')
    assert.equal(req.redirect, 'error')
    const body = await req.json()
    assert.equal(body.audio.input.transcription.language, 'zh')
    assert.equal(body.audio.data, wave().toString('base64'))
    calls++
    return new Response('data: {"type":"transcript.text.done","text":"ok"}\n\n',
      { headers: { 'content-type': 'text/event-stream' } })
  })
  const spec = ctx.speechToText.resolve({ audio: wave(), providerId: recognizer.id, language: 'zh' })
  const result = await ctx.speechToText.transcribe(spec, caller())
  assert.equal(result.text, 'ok')
  assert.equal(calls, 1)
  flags[speech] = false
  await refresh()
  assert(!ctx.textToSpeech.snapshot().providers.length)
  await remove(ctx.credentials, row.id)
  await refresh()
  assert(!ctx.speechToText.snapshot().providers.length)
})

test('StepAudio sends the model-specific PCM contract and rejects non-audio responses', async t => {
  const { stepSpeaker } = await import('../packages/extensions/stepfun.ts')
  const base = 'https://api.stepfun.com/v1/'
  const authorize = async () => ({ base, key: 'test-key' })
  let invalid = false
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body))
    assert.equal(body.sample_rate, 24000)
    assert.equal(body.response_format, 'pcm')
    if (body.model === 'stepaudio-3-gen') {
      assert.equal(url, base + 'audio/generate')
      assert.equal(body.scripts[0].text, 'Read this')
    } else {
      assert.equal(url, base + 'audio/speech')
      assert.equal(body.input, 'Read this')
    }
    return invalid ? Response.json({ error: 'upstream' }) :
      new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'audio/pcm' } })
  })
  for (const model of ['stepaudio-3-gen', 'stepaudio-3-tts']) {
    const speaker = stepSpeaker('speech', model, model, authorize)
    const synth = () => Array.fromAsync(speaker.synthesize({ voice: speaker.info.voices[0]!, text: 'Read this' }, caller()))
    invalid = false
    assert.equal((await synth()).at(0)?.byteLength, 2)
    invalid = true
    await assert.rejects(synth())
  }
})
