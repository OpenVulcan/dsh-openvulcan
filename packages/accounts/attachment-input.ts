import { inputEvidence, type ModelSpec } from '../model-catalog/runtime.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { extname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { FileAttachmentRef } from '@deepseek-ai/dsh-attachment'
import type { GenerateOptions, ModelModality, StreamChunk } from '@deepseek-ai/dsh-llm'
import type { Provider } from '@earendil-works/pi-ai'
import { object } from '../extensions/http.ts'
import { audioFormats, chatAudioPart } from '../media/design-audio.ts'
import { chatVideoPart, pdfPart, verifiedDesignInput } from '../media/design-input.ts'
import { inputLimit, matchesAudio, matchesMp4 } from '../media/input.ts'
import { directSettings, type DirectInput } from './contracts.ts'
import { designBase, designGrants, designInputs, type DesignGrants } from './open-design.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface ModelModalityMap { audio: 'audio'; video: 'video'; file: 'file' }
}

type Clip = { ref: FileAttachmentRef; kind: DirectInput; format: typeof audioFormats[number] | 'pdf' | 'mp4' }
type Input = { provider: string; model: string; session: string; clips: Clip[] }
const request = new AsyncLocalStorage<Input | undefined>()

function enabled(ctx: Context, account: string, model: string, kind: DirectInput) {
  return ctx.get('openvulcanControl')?.[directSettings[kind]]?.get()[account + '/' + model] === true
}

export function designModalities<T extends { inputModalities?: readonly ModelModality[] }>(ctx: Context,
  account: string, id: string, info: T, grants: DesignGrants, spec?: ModelSpec): T {
  const direct = designInputs(grants, spec).filter(kind => enabled(ctx, account, id, kind))
  const image = inputEvidence(spec, 'image')
  const narrow = image?.failed || (grants.withoutImage.has(id) && !image?.verified)
  if (!direct.length && !narrow) return info
  const inputs = new Set<ModelModality>(info.inputModalities ?? ['text'])
  if (narrow) inputs.delete('image')
  for (const kind of direct) inputs.add(kind)
  return { ...info, inputModalities: [...inputs] }
}

function currentInput(ctx: Context, options: GenerateOptions): Input | undefined {
  const { sessionId, provider, model, purpose, messages } = options
  if (!sessionId || purpose !== undefined) return
  // DSH injects user-role runtime reminders after the actual user prompt.
  // 宿主可在用户消息之后注入同角色的运行时提示。不能越过助手回复重新发送历史附件。
  const last = messages.findLast(m => {
    if (m.role !== 'user') return m.role === 'assistant' || m.role === 'tool'
    if (!m.source || m.source.kind === 'user') return true
    return 'form' in m.source && (m.source.form === 'recall' || m.source.form === 'relay')
  })
  if (last?.role !== 'user' || !('source' in last) || last.source?.kind !== 'user') return
  const clips = last.content.flatMap<Clip>(block => {
    if (block.type !== 'file') return []
    const ext = extname(block.attachment.name).toLowerCase()
    const format = ext === '.pdf' ? 'pdf' : ext === '.mp4' ? 'mp4' : audioFormats.find(f => ext === '.' + f)
    if (!format) return []
    const kind = format === 'pdf' ? 'file' : format === 'mp4' ? 'video' : 'audio'
    return enabled(ctx, provider, model, kind) ? [{ ref: block.attachment, kind, format }] : []
  })
  if (clips.length) return { provider, model, session: String(sessionId), clips }
}

// The core projects files to text before dispatch. Keep typed references local to this
// iterator, including prepared calls. No transcript mutation or session-wide file cache.
// 宿主会在分发前把文件转为文本。仅在本次流迭代期间保留结构化引用，不改历史，不跨请求缓存。
export function installAttachmentInput(ctx: Context) {
  ctx.on('llm/stream', (options, next) => {
    const input = currentInput(ctx, options)
    if (!input && !request.getStore()) return next()
    const stream = request.run(input, next)
    return {
      [Symbol.asyncIterator]() {
        const iterator = request.run(input, () => stream[Symbol.asyncIterator]())
        return {
          next: () => request.run(input, () => iterator.next()),
          return: async () => request.run(input, () => iterator.return?.() ?? { done: true as const, value: undefined }),
        } satisfies AsyncIterator<StreamChunk>
      },
    }
  })
}

async function encode(ctx: Context, { ref, format }: Clip, api: string, signal?: AbortSignal) {
  const store = ctx.get('attachments')
  if (!store?.readFileStream) throw new Error('Attachment storage unavailable.')
  const bytes = Buffer.alloc(ref.bytes)
  let offset = 0
  for await (const chunk of store.readFileStream(ref, signal)) {
    signal?.throwIfAborted()
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  if (offset !== ref.bytes) throw new Error('Incomplete attachment.')
  if (format === 'pdf') {
    if (bytes.toString('latin1', 0, 5) !== '%PDF-') throw new Error('Invalid PDF attachment.')
    return pdfPart(api, bytes.toString('base64'))
  }
  if (format === 'mp4') {
    if (!matchesMp4(bytes)) throw new Error('Invalid MP4 attachment.')
    return chatVideoPart('data:video/mp4;base64,' + bytes.toString('base64'))
  }
  if (!matchesAudio(bytes, format)) throw new Error('Invalid audio attachment.')
  const data = bytes.toString('base64')
  if (api === 'openai-responses') return { type: 'input_audio', audio_url: 'data:audio/' + (format === 'mp3' ? 'mpeg' : format) + ';base64,' + data }
  return chatAudioPart(format, data)
}

type Options = Parameters<Provider['streamSimple']>[2]
export function attachmentOptionsForRequest(ctx: Context, account: string, model: Parameters<Provider['streamSimple']>[0],
  options: Options, spec: ModelSpec | undefined): Options {
  const input = request.getStore()
  const api = model.api
  const base = api === 'anthropic-messages' ? new URL(designBase).origin : designBase
  if (!input || input.provider !== account || input.model !== model.id || input.session !== options?.sessionId ||
    spec?.id !== model.id || spec.api !== api || model.baseUrl !== base) return options
  const clips = input.clips.filter(c => verifiedDesignInput(spec, c.kind, c.format))
  if (!clips.length) return options
  const field = api === 'openai-responses' ? 'input' : 'messages'
  const text = api === 'openai-responses' ? 'input_text' : 'text'
  const active = () => clips.every(c => enabled(ctx, account, model.id, c.kind))
  return { ...options, async onPayload(body, target) {
    const payload = await options.onPayload?.(body, target) ?? body
    if (!active() || !object(payload) || payload.model !== model.id || !Array.isArray(payload[field])) {
      throw new Error('Attachment input route changed.')
    }
    if (clips.some(c => !Number.isSafeInteger(c.ref.bytes) || c.ref.bytes <= 0) ||
      clips.reduce((n, c) => n + c.ref.bytes, 0) > inputLimit) throw new Error('Invalid attachment input size.')
    const allowed = designInputs(await designGrants(options.apiKey), spec)
    if (!clips.every(c => allowed.includes(c.kind))) throw new Error('OpenDesign input unavailable for this account.')
    options.signal?.throwIfAborted()
    // Match only exact handles from this request. Never extract a path from message text.
    // 仅匹配本次附件生成的完整占位块，绝不从消息文本提取文件路径。
    const handles = clips.map(c => ctx.llm.fileRequestText(c.ref))
    const messages = [...payload[field]]
    const index = messages.findLastIndex(m => m?.role === 'user' && Array.isArray(m.content) &&
      m.content.some((part: unknown) => object(part) && part.type === text && part.text === handles[0]))
    const message = messages[index]
    if (!message) throw new Error('Missing attachment in the current prompt.')
    const content = [...message.content]
    let i = 0
    for (const [position, part] of content.entries()) {
      if (part.type !== text || !handles.includes(part.text)) continue
      if (handles[i] !== part.text || !clips[i]) throw new Error('Ambiguous attachment in the current prompt.')
      const encoded = await encode(ctx, clips[i++]!, api, options.signal)
      content[position] = api === 'anthropic-messages' && part.cache_control
        ? { ...encoded, cache_control: part.cache_control } : encoded
    }
    options.signal?.throwIfAborted()
    if (i !== clips.length || !active()) throw new Error('Attachment input changed.')
    messages[index] = { ...message, content }
    return { ...payload, [field]: messages }
  } }
}
