import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions, StreamChunk } from '@deepseek-ai/dsh-llm'
import { planId } from './contracts.ts'
import { object } from './protocol.ts'

type Session = NonNullable<ReturnType<Context['sessions']['get']>>
type Window = Record<string, unknown>[]
const tag = 'openvulcan.chatgpt.compaction.v1:'
const owner = (subject: string) => createHash('sha256').update(subject).digest('hex')

// Only Harness-selected compaction regions opt in. A short input can finish as a normal text summary.
// 只对宿主选定的压缩区间启用。短上下文未触发远端压缩时保留同次请求的文字摘要。
export const contextManagement = [{ type: 'compaction', compact_threshold: 1024 }] as const

function latestWindow(output: unknown): Window | undefined {
  if (!Array.isArray(output)) throw new Error('Missing ChatGPT compaction output.')
  const at = output.findLastIndex(item => object(item) && item.type === 'compaction')
  if (at < 0) return
  const state = output[at]
  const window = output.slice(at)
  if (typeof state.encrypted_content !== 'string' || !state.encrypted_content.trim() ||
      !window.slice(1).every(item => object(item) && (item.type === 'reasoning' ||
        item.type === 'configuration_update' || (item.type === 'message' && item.role === 'assistant')))) {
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
        const text = tag + JSON.stringify({ owner: owner(subject), output: this.output })
        yield { type: 'block-start', index: next, blockType: 'reasoning' }
        yield { type: 'block-end', index: next, block: { type: 'reasoning', text } }
      }
      if (usage) yield usage
      yield { type: 'finish', reason: chunk.reason }
    }
  }
}

const latest = new WeakMap<Session, { id: string; raw?: string }>()
const batchSize = 64

async function readCheckpoint(session: Session, id: string, signal?: AbortSignal) {
  const cached = latest.get(session)
  if (cached?.id === id) return cached.raw
  // Look up the committed transaction, including inherited events after a fork, once per session.
  // 按事务 ID 定位已提交的原始输出，包含分支继承的历史。缓存随会话释放。
  for (let end = Number(session.seq); end > 0; end -= batchSize) {
    signal?.throwIfAborted()
    const events = await session.readEvents(Math.max(0, end - batchSize) as Session['seq'], end as Session['seq'])
    for (const event of events) {
      const data: unknown = event.data
      if (String(event.type) !== 'compaction/summary' || !object(data) || data.compactionId !== id) continue
      const block = data.provider === planId && Array.isArray(data.rawOutput) && data.rawOutput.findLast(
        b => object(b) && b.type === 'reasoning' && typeof b.text === 'string' && b.text.startsWith(tag))
      const raw: string | undefined = block ? block.text.slice(tag.length) : undefined
      latest.set(session, { id, raw })
      return raw
    }
  }
}

export async function prepareHistory(ctx: Context, request: GenerateOptions<string>, subject: string) {
  const messages = request.messages.slice()
  const replacements = new Map<string, Window>()
  for (const [index, message] of messages.entries()) {
    const source: unknown = message.source
    if (message.role !== 'user' || !object(source) || source.kind !== 'compact-checkpoint' ||
        typeof source.compactionId !== 'string') continue
    const session = request.sessionId && ctx.get('sessions')?.get(request.sessionId)
    const raw = session && await readCheckpoint(session, source.compactionId, request.signal)
    // Text remains portable across accounts, detached requests, older checkpoints and providers.
    // 跨账号、离线请求和旧检查点使用宿主已有的文字摘要，不发送其他账号的加密状态。
    if (!raw) continue
    let data: unknown
    try { data = JSON.parse(raw) } catch { throw new Error('Unreadable ChatGPT checkpoint.') }
    if (!object(data) || typeof data.owner !== 'string') throw new Error('Invalid ChatGPT checkpoint.')
    if (data.owner !== owner(subject)) continue
    const window = latestWindow(data.output)
    if (!window) throw new Error('Missing ChatGPT compaction item.')
    const text = randomUUID()
    replacements.set(text, window)
    messages[index] = { ...message, content: [{ type: 'text', text }] }
  }

  // Replace just the identified node after pi-ai projection. Never interpret user text as a reference.
  // 只替换已定位的宿主消息，后续工具结果、插队和子代理回流均保持原位。
  function restore(input: unknown[]) {
    if (!replacements.size) return input
    const pending = new Map(replacements)
    const result: unknown[] = []
    for (const item of input) {
      const block = object(item) && item.role === 'user' && Array.isArray(item.content) &&
        item.content.length === 1 ? item.content[0] : undefined
      const window = block?.type === 'input_text' && pending.get(block.text)
      if (window) {
        pending.delete(block.text)
        for (const original of window) result.push(original)
      } else result.push(item)
    }
    if (pending.size) throw new Error('Cannot project ChatGPT checkpoint into this request.')
    return result
  }
  return { messages, restore, capture: request.purpose === 'compaction' ? new CompactCapture() : undefined }
}
export type PreparedHistory = Awaited<ReturnType<typeof prepareHistory>>
