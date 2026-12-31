import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { CredentialStore } from '@earendil-works/pi-ai'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { createUserMessage, LlmRuntime, type ContextFormed, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { nativeAccount, sources } from '../packages/accounts/native.ts'
import { installAttachmentInput } from '../packages/accounts/attachment-input.ts'
import { inputLimit } from '../packages/media/input.ts'
import { seedCatalog } from './seed-catalog.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'runtime-context': { kind: 'runtime-context' } & ContextFormed
    'latest-reminder': { kind: 'latest-reminder' } & ContextFormed
  }
  interface LlmRequestPurposeMap { 'audio-test': true }
}

test('OpenDesign direct audio uses the current DSH attachment and the selected account only', async t => {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  const llm = new LlmRuntime(ctx)
  ctx.provide('settings', { describe: () => [] })
  const selected: Record<string, boolean> = {}
  ctx.provide('openvulcanControl', { nativeAudio: { get: () => selected }, additionalModels: { get: () => ({}) } })
  const wav = Buffer.from('RIFF....WAVE')
  const mp3 = Buffer.from('ID3example')
  const reads: string[] = []
  ctx.provide('attachments', {
    async *readFileStream(ref: FileAttachmentRef) {
      reads.push(ref.name)
      const bytes = ref.name === 'test.MP3' ? mp3 : wav
      yield bytes.subarray(0, 3)
      await Promise.resolve()
      yield bytes.subarray(3)
    },
  })
  installAttachmentInput(ctx)
  const source = sources(ctx, seedCatalog()).find(s => s.id === 'open-design')!
  const model = 'gemini-3.7-flash'
  const blocked = 'seed-2.1-lite'
  let key = 'test-direct'
  const posted: { role: string; content: { type: string; text?: string; input_audio?: { data: string; format: string } }[] }[][] = []
  t.mock.method(globalThis, 'fetch', async (url: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(url, init)
    assert.equal(request.headers.get('authorization'), 'Bearer ' + key)
    if (request.url === source.gateway!.baseURL + '/models') return Response.json({ data: [model, blocked].map(id =>
      ({ id, kind: 'chat', enabled: true, architecture: { input_modalities: key === 'test-without-audio' ? ['text'] : ['text', 'image', 'audio'] } })) })
    assert.equal(request.url, source.gateway!.baseURL + '/chat/completions')
    posted.push((await request.json()).messages)
    return Response.json({ error: { message: 'fixture' } }, { status: 400 })
  })
  const provider = 'ov-account-direct'
  const row = { id: provider, label: 'A', provider: source.id, binding: source.binding }
  const store: CredentialStore = { read: async () => ({ type: 'api_key', key }), list: async () => [],
    modify: async () => { throw new Error('Unexpected credential update.') },
    delete: async () => { throw new Error('Unexpected credential deletion.') } }
  const { adapter } = nativeAccount(ctx, row, source, store, new AbortController().signal)
  t.after(llm.registerAdapter([provider], adapter))
  const prompt = (name: string, bytes: number) => createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'text', text: 'listen' }, { type: 'file', attachment: { name, bytes, attachmentId: ('sha256:' + 'a'.repeat(64)) as FileAttachmentRef['attachmentId'] } },
  ] })
  const options: GenerateOptions = { provider, model, sessionId: 'session-current' as GenerateOptions['sessionId'],
    messages: [prompt('test.wav', wav.length)] }
  const send = async (opts = options) => Array.fromAsync(llm.stream(opts))
  const parts = () => posted.at(-1)!.at(-1)!.content
  const native = async () => (await llm.resolveModelInfo(provider, model)).inputModalities?.includes('audio')
  assert.equal(await native(), false)
  await send()
  assert.equal(reads.length, 0)
  assert(parts().some(p => p.text?.includes('test.wav')))
  selected[provider + '/' + model] = true
  selected[provider + '/' + blocked] = true
  assert.equal(await native(), true)
  assert((await llm.resolveModelInfo(provider, model)).inputModalities?.includes('image'))
  assert.deepEqual((await llm.listModels(provider)).filter(m => m.inputModalities?.includes('audio')).map(m => m.id), [model])
  const call = await llm.prepareCall({ provider, model })
  const result = await Array.fromAsync(call.stream({ ...options, ...call.config }))
  assert.equal(posted.length, 2, JSON.stringify(result.at(-1)))
  assert.deepEqual(parts(), [{ type: 'text', text: 'listen' },
    { type: 'input_audio', input_audio: { data: wav.toString('base64'), format: 'wav' } }])
  assert.equal(options.messages[0]!.content[1]!.type, 'file')
  const reminder = createUserMessage({ source: { kind: 'runtime-context', form: 'snapshot', sections: [] },
    content: [{ type: 'text', text: 'runtime reminder' }] })
  const latest = createUserMessage({ source: { kind: 'latest-reminder' }, content: [{ type: 'text', text: 'latest' }] })
  await send({ ...options, messages: [...options.messages, reminder, latest] })
  assert.equal(posted.at(-1)!.at(-3)?.content.at(-1)?.input_audio?.data, wav.toString('base64'))
  assert.equal(parts()[0]?.text, 'latest')
  await Promise.all([send(), send({ ...options, messages: [prompt('test.MP3', mp3.length)] })])
  assert.deepEqual(posted.slice(-2).map(m => m.at(-1)!.content.at(-1)?.input_audio?.format).sort(), ['mp3', 'wav'])
  const readCount = reads.length
  await send({ ...options, messages: [...options.messages, createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'continue' }] })] })
  await send({ ...options, purpose: 'audio-test' })
  await send({ ...options, model: blocked })
  await send({ ...options, messages: [prompt('document.pdf', 123)] })
  assert.equal(reads.length, readCount)
  const count = posted.length
  await send({ ...options, messages: [prompt('big.wav', inputLimit + 1)] })
  assert.equal(reads.length, readCount)
  await send({ ...options, messages: [prompt('bad.mp3', wav.length)] })
  assert.equal(posted.length, count)
  const oauth = sources(ctx, seedCatalog()).find(s => s.id === 'open-design-account')!
  const other = { ...row, id: 'ov-account-oauth', provider: oauth.id, binding: oauth.binding }
  key = 'test-runtime'
  const registered = nativeAccount(ctx, other, oauth, { ...store, read: async () => ({
    type: 'oauth', access: 'test-runtime', refresh: '', controlKey: 'never-forward', expires: Number.MAX_SAFE_INTEGER,
  }) }, new AbortController().signal)
  t.after(llm.registerAdapter([other.id], registered.adapter))
  await send({ ...options, provider: other.id })
  assert.equal(posted.length, count + 1)
  assert(!parts().some(p => p.input_audio))
  selected[other.id + '/' + model] = true
  await send({ ...options, provider: other.id })
  assert.equal(parts().at(-1)?.input_audio?.data, wav.toString('base64'))
  key = 'test-without-audio'
  assert.equal(await native(), false)
  assert.deepEqual((await llm.resolveModelInfo(provider, model)).inputModalities, ['text'])
  assert.deepEqual((await llm.listModels(provider)).find(m => m.id === model)?.inputModalities, ['text'])
  await send()
  assert.equal(posted.length, count + 2)
})
