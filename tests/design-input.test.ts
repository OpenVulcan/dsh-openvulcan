import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { CredentialStore } from '@earendil-works/pi-ai'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import { createUserMessage, LlmRuntime, type GenerateOptions } from '@deepseek-ai/dsh-llm'
import { nativeAccount, sources } from '../packages/accounts/native.ts'
import { installAttachmentInput } from '../packages/accounts/attachment-input.ts'
import { verifiedDesignInput } from '../packages/media/design-input.ts'
import { inputLimit } from '../packages/media/input.ts'
import { seedCatalog } from './seed-catalog.ts'

test('OpenDesign inline documents and video follow the verified protocol, current account and opt-in', async t => {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  const llm = new LlmRuntime(ctx)
  ctx.provide('settings', { describe: () => [] })
  const pdf: Record<string, boolean> = {}
  const mp4: Record<string, boolean> = {}
  ctx.provide('openvulcanControl', { nativePdf: { get: () => pdf }, nativeVideo: { get: () => mp4 },
    additionalModels: { get: () => ({}) } })
  const files: Record<string, Buffer> = {
    'x.PDF': Buffer.from('%PDF-1.7\nfixture\n%%EOF'),
    'y.mp4': Buffer.from('\x00\x00\x00\x18ftypisom'),
    'fake.pdf': Buffer.from('not a pdf'), 'fake.mp4': Buffer.from('not a video'),
  }
  const reads: string[] = []
  ctx.provide('attachments', { async *readFileStream(ref: FileAttachmentRef) {
    reads.push(ref.name)
    yield files[ref.name]!
  } })
  installAttachmentInput(ctx)
  const source = sources(ctx, seedCatalog()).find(s => s.id === 'open-design')!
  const provider = 'ov-account-verified'
  let key = 'fixture-doc'
  const sent: { endpoint: string; parts: { type: string; text?: string; [key: string]: any }[] }[] = []
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init)
    if (req.url.endsWith('/models')) return Response.json({ data: source.gateway!.models.map(({ id }) =>
      ({ id, kind: 'chat', enabled: true, architecture: { input_modalities: key === 'fixture-doc'
        ? ['text', 'image', 'file', 'video'] : ['text', 'image'] } })) })
    const body = await req.json()
    const parts = (body.messages ?? body.input).findLast((m: { role: string }) => m.role === 'user')?.content
    sent.push({ endpoint: new URL(req.url).pathname, parts })
    return Response.json({ error: { message: 'fixture' } }, { status: 400 })
  })
  const store: CredentialStore = { read: async () => ({ type: 'api_key', key }), list: async () => [],
    modify: async () => { throw new Error('Unexpected credential update.') },
    delete: async () => { throw new Error('Unexpected credential deletion.') } }
  const { adapter } = nativeAccount(ctx, { id: provider, label: 'test', provider: source.id, binding: source.binding },
    source, store, new AbortController().signal)
  t.after(llm.registerAdapter([provider], adapter))
  const sessionId = 'active' as GenerateOptions['sessionId']
  const prompt = (names: string[], size?: number) => createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'text', text: 'describe' }, ...names.map((name, i) => ({ type: 'file' as const, attachment: {
      name, bytes: size ?? files[name]!.length, attachmentId: ('sha256:' + String(i).repeat(64)) as FileAttachmentRef['attachmentId'],
    } })),
  ] })
  const send = async (model: string, names: string[], size?: number) =>
    Array.fromAsync(llm.stream({ sessionId, model, provider, messages: [prompt(names, size)] }))
  const both = 'gemini-3.7-flash'
  const route = provider + '/' + both
  await send(both, ['x.PDF', 'y.mp4'])
  assert.equal(reads.length, 0)
  assert(sent.at(-1)?.parts.every(p => p.type === 'text'))
  for (const spec of source.gateway!.models) {
    const { id, api } = spec
    const accountKey = provider + '/' + id
    pdf[accountKey] = mp4[accountKey] = true
    const info = await llm.resolveModelInfo(provider, id)
    for (const kind of ['file', 'video'] as const) {
      const outcome = spec.capabilities?.inputs?.find(i => i.kind === kind)?.checks?.findLast(c => c.api === api)?.status
      if (!outcome) continue
      const name = kind === 'file' ? 'x.PDF' : 'y.mp4'
      const pass = outcome === 'passed'
      const before = sent.length
      const opened: number = reads.length
      assert.equal(info.inputModalities?.includes(kind), pass, id)
      const events = await send(id, [name])
      assert.equal(sent.length, before + 1, id + ' ' + JSON.stringify(events.at(-1)))
      assert.equal(reads.length, opened + Number(pass), id)
      const { endpoint, parts } = sent.at(-1)!
      const part = parts.at(-1)!
      if (!pass) {
        assert(part.text?.includes(name))
        continue
      }
      const data = files[name]!.toString('base64')
      assert.equal(parts[0]?.text, 'describe')
      assert(!JSON.stringify(part).includes(name))
      if (kind === 'video') {
        assert.equal(endpoint, '/v1/chat/completions')
        assert.deepEqual(part, { type: 'video_url', video_url: { url: 'data:video/mp4;base64,' + data } })
      } else if (api === 'anthropic-messages') {
        assert.equal(endpoint, '/v1/messages')
        assert.equal(part.type, 'document')
        assert.deepEqual(part.source, { type: 'base64', media_type: 'application/pdf', data })
      } else if (api === 'openai-responses') {
        assert.equal(endpoint, '/v1/responses')
        assert.equal(part.type, 'input_file')
        assert.equal(part.file_data, 'data:application/pdf;base64,' + data)
      } else {
        assert.equal(endpoint, '/v1/chat/completions')
        assert.equal(part.type, 'file')
        assert.equal(part.file.file_data, 'data:application/pdf;base64,' + data)
      }
    }
  }
  assert(!verifiedDesignInput({ ...source.gateway!.models.find(m => m.id === both)!, api: 'openai-responses' }, 'file'))
  assert(!verifiedDesignInput(undefined, 'video'))
  await send(both, ['x.PDF', 'y.mp4'])
  assert.deepEqual(sent.at(-1)?.parts.map(p => p.type), ['text', 'file', 'video_url'])
  pdf[route] = false
  await send(both, ['x.PDF', 'y.mp4'])
  assert.deepEqual(sent.at(-1)?.parts.map(p => p.type), ['text', 'text', 'video_url'])
  pdf[route] = true
  const count = sent.length
  await send(both, ['fake.pdf'])
  await send(both, ['fake.mp4'])
  const previous = reads.length
  await send(both, ['x.PDF', 'y.mp4'], inputLimit)
  assert.equal(sent.length, count)
  await Array.fromAsync(llm.stream({ provider, model: both, sessionId, messages: [prompt(['x.PDF']), prompt([])] }))
  assert.equal(sent.length, count + 1)
  key = 'fixture-without-file-grants'
  assert.deepEqual((await llm.resolveModelInfo(provider, both)).inputModalities, ['text', 'image'])
  await send(both, ['x.PDF', 'y.mp4'])
  assert.equal(sent.length, count + 1)
  assert.equal(reads.length, previous)
})

test('OpenDesign retains catalog vision only for the verified M4 route when the account lists text alone', async t => {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  const llm = new LlmRuntime(ctx)
  ctx.provide('settings', { describe: () => [] })
  ctx.provide('openvulcanControl', { additionalModels: { get: () => ({}) } })
  const image = { attachmentId: ('sha256:' + 'a'.repeat(64)) as FileAttachmentRef['attachmentId'],
    mediaType: 'image/png' as const, width: 1, height: 1, bytes: 1 }
  ctx.provide('attachments', { imageHostPath: () => '/fixture.png', readImageRequest: async () => ({
    ...image, attachment: image, data: Uint8Array.of(1), variantId: 'sha256:' + 'b'.repeat(64),
    depth: 'uchar', space: 'srgb', hasAlpha: true,
  }) })
  const source = sources(ctx, seedCatalog()).find(s => s.id === 'open-design')!
  const provider = 'ov-account-vision'
  const model = 'minimax-m4'
  const other = 'gemini-3.7-flash'
  const posted: { model: string; messages: { content: { type: string; image_url?: { url: string } }[] }[] }[] = []
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init)
    if (req.url === source.gateway!.baseURL + '/models') return Response.json({ data: [model, other].map(id =>
      ({ id, kind: 'chat', enabled: true, architecture: { input_modalities: ['text'] } })) })
    assert.equal(req.url, source.gateway!.baseURL + '/chat/completions')
    posted.push(await req.json())
    return Response.json({ error: { message: 'fixture' } }, { status: 400 })
  })
  const store: CredentialStore = { read: async () => ({ type: 'api_key', key: 'fixture-m4-vision' }),
    list: async () => [], modify: async () => { throw new Error('Unexpected credential update.') },
    delete: async () => { throw new Error('Unexpected credential deletion.') } }
  const { adapter } = nativeAccount(ctx, { id: provider, label: 'test', provider: source.id, binding: source.binding },
    source, store, new AbortController().signal)
  t.after(llm.registerAdapter([provider], adapter))
  const listed = await llm.listModels(provider)
  assert.deepEqual(listed.find(m => m.id === model)?.inputModalities, ['text', 'image'])
  assert.deepEqual(listed.find(m => m.id === other)?.inputModalities, ['text'])
  assert.deepEqual((await llm.resolveModelInfo(provider, model)).inputModalities, ['text', 'image'])
  assert(!verifiedDesignInput({ ...source.gateway!.models.find(m => m.id === model)!, api: 'openai-responses' }, 'image'))
  const call = await llm.prepareCall({ provider, model })
  assert.deepEqual(call.inputModalities, ['text', 'image'])
  const messages = [createUserMessage({ source: { kind: 'user' }, content: [
    { type: 'text', text: 'describe' }, { type: 'image', attachment: image },
  ] })]
  const events = await Array.fromAsync(call.stream({ ...call.config, messages }))
  assert.equal(posted.length, 1, JSON.stringify(events.at(-1)))
  assert.equal(posted[0]?.model, model)
  assert.equal(posted[0]?.messages.at(-1)?.content.find(p => p.type === 'image_url')?.image_url?.url,
    'data:image/png;base64,AQ==')
})
