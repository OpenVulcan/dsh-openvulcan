import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { planId } from './contracts.ts'
import { object } from './protocol.ts'

type Session = NonNullable<ReturnType<Context['sessions']['get']>>
type Window = Record<string, unknown>[]
const tag = 'openvulcan.chatgpt.compaction.v1:'
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
type Messages = GenerateOptions['messages']
type Message = Messages[number]
const minimum = 1024

export function management(window: number, purpose?: string, limit = 0, priorInput = 0) {
  // Leave room before Harness's pressure check. A dedicated summary opts in immediately.
  // 给宿主预算检查留出余量。专门的压缩请求仍使用最低阈值。
  const pressure = Math.min(window * 0.9, window - 32768)
  const target = Math.floor(pressure - window * 0.1)
  const initial = limit > 0 ? Math.min(limit, target) : target
  // A large user message can survive compression verbatim. Allow growth before
  // asking again, without moving the threshold beyond the host's safety margin.
  // 大段用户输入可能被原样保留。给后续增量留出空间，仍在宿主保护线前触发。
  const next = priorInput > 0 ? Math.min(pressure - window * 0.02, priorInput + window * 0.05) : 0
  const threshold = purpose === 'compaction' ? minimum : Math.max(minimum, initial, Math.floor(next))
  return [{ type: 'compaction', compact_threshold: threshold }]
}

function latestWindow(output: unknown, inline = false): Window | undefined {
  if (!Array.isArray(output)) throw new Error('Missing ChatGPT compaction output.')
  const at = output.findLastIndex(item => object(item) && item.type === 'compaction')
  if (at < 0) return
  const state = output[at]
  const window = output.slice(at)
  if (typeof state.encrypted_content !== 'string' || !state.encrypted_content.trim() ||
      !window.slice(1).every(item => object(item) && (item.type === 'reasoning' ||
        item.type === 'configuration_update' || (item.type === 'message' && item.role === 'assistant') ||
        (inline && (item.type === 'function_call' || item.type === 'custom_tool_call') &&
          typeof item.call_id === 'string' && typeof item.name === 'string')))) {
    throw new Error('Invalid ChatGPT compaction output.')
  }
  return window
}

export class CompactCapture {
  private output?: Window

  observe(event: unknown) {
    if (object(event) && event.type === 'response.completed' && object(event.response)) {
      this.output = latestWindow(event.response.output)
    }
  }

  // DSH commits all blocks to compaction/summary.rawOutput but projects only text onto its surface.
  // DSH 只将文本放回对话，完整输出随同一次压缩事务入库。失败或取消时不发布检查点。
  async *record(chunks: AsyncIterable<StreamChunk>, subject: string, signal: AbortSignal): AsyncGenerator<StreamChunk> {
    let next = 0
    let usage: Extract<StreamChunk, { type: 'usage' }> | undefined
    for await (const chunk of chunks) {
      if (chunk.type === 'block-start') next = Math.max(next, chunk.index + 1)
      if (chunk.type === 'usage') {
        usage = chunk
        continue
      }
      if (chunk.type !== 'finish') {
        yield chunk
        continue
      }
      if (this.output && chunk.reason.kind === 'stop') {
        signal.throwIfAborted()
        const text = tag + JSON.stringify({ owner: digest(subject), output: this.output })
        yield { type: 'block-start', index: next, blockType: 'reasoning' }
        yield { type: 'block-end', index: next, block: { type: 'reasoning', text } }
      }
      if (usage) yield usage
      yield { type: 'finish', reason: chunk.reason }
    }
  }
}

// Bind a completed provider response to precisely the input it covered. A later user
// insertion or relay must never be swept into the replacement.
// 只允许覆盖本次请求实际看到的前缀，不能把后续插队消息和子代理回流包含进去。
export function prefixKey(messages: Messages) {
  return digest(JSON.stringify(messages.map(message => message.id)))
}

export function inlineFor(message: Message | undefined, subject: string, provider: string = planId) {
  if (message?.role !== 'assistant' || message.source.provider !== provider) return
  const replay = message.source.replayState
  if (!object(replay) || !object(replay.response)) return
  const state = replay.response.openvulcanCompaction
  if (!object(state) || state.owner !== digest(subject) || typeof state.id !== 'string' ||
      typeof state.prefix !== 'string') return
  const output = latestWindow(state.output, true)
  if (output) return { id: state.id, prefix: state.prefix, output,
    user: typeof state.user === 'string' ? state.user : undefined,
    input: typeof state.input === 'number' && Number.isSafeInteger(state.input) ? state.input : 0 }
}

export class InlineCapture {
  private output?: Window
  private input = 0

  constructor(private readonly user?: string) {}

  observe(event: unknown) {
    if (!object(event)) return
    if (event.type === 'response.created') this.output = undefined
    if (event.type === 'response.completed' && object(event.response)) {
      this.output = latestWindow(event.response.output, true)
      const usage = event.response.usage
      this.input = object(usage) && typeof usage.input_tokens === 'number' ? usage.input_tokens : 0
    }
  }

  async *record(chunks: AsyncIterable<StreamChunk>, subject: string, request: GenerateOptions): AsyncGenerator<StreamChunk> {
    for await (const chunk of chunks) {
      if (chunk.type !== 'finish' || !this.output || (chunk.reason.kind !== 'stop' && chunk.reason.kind !== 'tool-calls') ||
          !chunk.replayState || !object(chunk.replayState.response)) {
        yield chunk
        continue
      }
      request.signal?.throwIfAborted()
      const state = { id: randomUUID(), owner: digest(subject), prefix: prefixKey(request.messages),
        input: this.input, ...(this.user ? { user: this.user } : {}), output: this.output }
      yield { ...chunk, replayState: { ...chunk.replayState, response: {
        ...chunk.replayState.response, openvulcanCompaction: state,
      } } }
    }
  }
}

const latest = new WeakMap<Session, { id: string; raw?: string }>()
const batchSize = 64

async function readCheckpoint(session: Session, id: string, provider: string, signal?: AbortSignal) {
  const route = provider + '/' + id
  const cached = latest.get(session)
  if (cached?.id === route) return cached.raw
  // Look up the committed transaction, including inherited events after a fork, once per session.
  // 按事务 ID 定位已提交的原始输出，包含分支继承的历史。缓存随会话释放。
  for (let end = Number(session.seq); end > 0; end -= batchSize) {
    signal?.throwIfAborted()
    const events = await session.readEvents(Math.max(0, end - batchSize) as Session['seq'], end as Session['seq'])
    for (const event of events) {
      const data: unknown = event.data
      if (String(event.type) !== 'compaction/summary' || !object(data) || data.compactionId !== id) continue
      const block = data.provider === provider && Array.isArray(data.rawOutput) && data.rawOutput.findLast(
        b => object(b) && b.type === 'reasoning' && typeof b.text === 'string' && b.text.startsWith(tag))
      const raw: string | undefined = block ? block.text.slice(tag.length) : undefined
      latest.set(session, { id: route, raw })
      return raw
    }
  }
}

export async function prepareHistory(ctx: Context, request: GenerateOptions<string>, subject: string) {
  const messages = request.messages.slice()
  let priorInput = 0
  let user: string | undefined
  const replacements = new Map<string, { window: Window; through?: string }>()
  for (const [index, message] of messages.entries()) {
    if (message.role === 'user' && message.source?.kind === 'user') user = message.id
    const source: unknown = message.source
    if (message.role !== 'user' || !object(source) || source.kind !== 'compact-checkpoint' ||
        typeof source.compactionId !== 'string') continue
    const assistant = messages[index + 1]
    const inline = inlineFor(assistant, subject, request.provider)
    if (inline && inline.id === source.compactionId && assistant?.role === 'assistant') {
      user = inline.user ?? message.id
      priorInput = inline.input
      // Keep tool pairs intact through pi-ai validation. Replace the bounded assistant
      // projection once, including any tool calls already carried by the native suffix.
      // 保留工具配对直至 pi-ai 完成转换，再整体替换助手输出，避免重复发送工具调用。
      const text = randomUUID()
      const through = randomUUID()
      const replay = assistant.source.replayState
      const state = object(replay) && Array.isArray(replay.blocks)
        ? { ...replay, blocks: [...replay.blocks, { type: 'text' }] } : replay
      messages[index] = { ...message, content: [{ type: 'text', text }] }
      messages[index + 1] = { ...assistant, source: { ...assistant.source, replayState: state },
        content: [...assistant.content, { type: 'text', text: through }] }
      replacements.set(text, { window: inline.output, through })
      continue
    }
    user = message.id
    const session = request.sessionId && ctx.get('sessions')?.get(request.sessionId)
    const raw = session && await readCheckpoint(session, source.compactionId, request.provider, request.signal)
    // Text remains portable across accounts, detached requests, older checkpoints and providers.
    // 跨账号、离线请求和旧检查点使用宿主已有的文字摘要，不发送其他账号的加密状态。
    if (!raw) continue
    let data: unknown
    try { data = JSON.parse(raw) } catch { throw new Error('Unreadable ChatGPT checkpoint.') }
    if (!object(data) || typeof data.owner !== 'string') throw new Error('Invalid ChatGPT checkpoint.')
    if (data.owner !== digest(subject)) continue
    const window = latestWindow(data.output)
    if (!window) throw new Error('Missing ChatGPT compaction item.')
    const text = randomUUID()
    replacements.set(text, { window })
    messages[index] = { ...message, content: [{ type: 'text', text }] }
  }

  // Replace just the identified node after pi-ai projection. Never interpret user text as a reference.
  // 只替换已定位的宿主消息，后续工具结果、插队和子代理回流均保持原位。
  function restore(input: unknown[]) {
    if (!replacements.size) return input
    const pending = new Map(replacements)
    const result: unknown[] = []
    let through: string | undefined
    for (const item of input) {
      if (through) {
        if (!object(item) || typeof item.type !== 'string' ||
            !['message', 'function_call', 'custom_tool_call', 'reasoning', 'configuration_update'].includes(item.type) ||
            (item.type === 'message' && item.role !== 'assistant')) throw new Error('Invalid ChatGPT response boundary.')
        if (item.role === 'assistant' && Array.isArray(item.content) && item.content[0]?.text === through) through = undefined
        continue
      }
      const block = object(item) && item.role === 'user' && Array.isArray(item.content) &&
        item.content.length === 1 ? item.content[0] : undefined
      const window = block?.type === 'input_text' && pending.get(block.text)
      if (window) {
        pending.delete(block.text)
        through = window.through
        for (const original of window.window) result.push(original)
      } else result.push(item)
    }
    if (through || pending.size) throw new Error('Cannot project ChatGPT checkpoint into this request.')
    return result
  }
  return { messages, restore, user, priorInput, capture: request.purpose === 'compaction' ? new CompactCapture() : undefined,
    inline: !request.purpose && request.sessionId ? new InlineCapture(user) : undefined }
}
export type PreparedHistory = Awaited<ReturnType<typeof prepareHistory>>
