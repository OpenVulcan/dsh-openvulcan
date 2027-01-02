import { redact, textPage } from './redact.ts'
import { digest } from './domain.ts'
import type { HostEvent, Message, Session, SurfaceEdit } from './host.ts'
import { excerpt, tokens } from './material.ts'
import type { ProjectMemory } from './service.ts'
import type { StreamRequest } from './usage-metrics.ts'

// Only the model's view of older read results changes. Instructions, task
// state, notifications, model reasoning and all current work stay in order.
const threshold = 48_000
const recent = 12_000
const marker = '{"cobotFollowUpPreview":true,'
const reads = new Set(['ovbot_workspace', 'ovbot_connector', 'web_search', 'web_fetch'])

function body(event: HostEvent) {
  const message = event.data.message
  if (event.type !== 'tool/result' || event.data.error || message?.isError || !message?.toolCallId ||
    message.content?.length !== 1 || message.content[0].type !== 'text') return
  return message.content[0].text
}

function legacyVersion(text: string) {
  try { return JSON.parse(text).version } catch { return undefined }
}

function preview(text: string, result: Archive) {
  return JSON.stringify({
    cobotFollowUpPreview: true, version: digest(text), tool: result.name, characters: text.length,
    recall: { tool: "ovbot_history", ref: result.ref },
    excerpt: excerpt(text, 240).text,
  })
}

// Follow only host-certified one-to-one rewrites of this same tool result.
// Never use a locator from model arguments or from the output of a tool.
function prior(session: Session, event: HostEvent) {
  const op = event.surfaceOp
  if (!op || op === 'append' || op.startSeq !== op.endSeq || op.startSeq >= event.seq ||
    event.sourceEventSeqs?.length !== 1 || event.sourceEventSeqs[0] !== op.startSeq) return
  const source = session.eventAt?.(op.startSeq)
  if (source?.type === 'tool/result' && source.data.message?.toolCallId === event.data.message?.toolCallId)
    return source
}

type Archive = { name: string; ref: string; seq: number; text: string; args: Record<string, unknown> }
function original(session: Session, node: HostEvent): Archive | undefined {
  // A previous follow-up can have restored this result. Follow the original
  // call, but never expand a host prune, an experiment or an edited result.
  let raw = node
  while (raw.surfaceOp !== 'append') {
    const parent = prior(session, raw)
    if (!parent) return
    raw = parent
  }
  const text = body(raw)
  if (!text || raw.seq < session.inheritedEventCount || raw.sourceEventSeqs?.length !== 1 ||
    raw.data.message?.source?.callId !== raw.data.message?.toolCallId) return
  const call = session.eventAt?.(raw.sourceEventSeqs[0])
  const name = call?.data.name
  if (!name || !reads.has(name) || call?.type !== 'tool/call' || call.seq >= raw.seq ||
    call.data.callId !== raw.data.message?.toolCallId) return
  try {
    const args = JSON.parse(call.data.arguments ?? '')
    if (!args || typeof args !== 'object' || Array.isArray(args) ||
      (name === 'ovbot_connector' && ['propose', 'list'].includes(args.operation))) return
    const seq = raw.seq
    const ref = seq + '.' + digest(JSON.stringify([session.id, session.header.createdAt, seq, call.data.callId, text]))
    return { seq, name, ref, text, args }
  } catch { return }
}

// Only original read-only events in a completed, still authorized turn are evidence.
// 只允许回查已结束且仍获授权的原始只读结果。调用 ID 可能跨轮重复。
export function readArchive(session: Session, before: number, input: Record<string, unknown>,
  authorize: (item: Archive, start: number, end: number) => boolean) {
  const offset = Number(input.offset ?? 0)
  if (!Number.isSafeInteger(offset) || offset < 0) throw Error('invalid_input')
  const query = String(input.query ?? '').toLowerCase()
  const records = []
  let end = -1
  let pending: HostEvent[] = []
  for (let seq = before - 1; seq >= session.inheritedEventCount; seq--) {
    const event = session.eventAt?.(seq)
    if (!event || event.data.source?.kind === 'cobot-revoked') break
    if (event.type === 'turn/end') { end = seq; pending = [] }
    if (end < 0) continue
    if (event.type === 'tool/result' && event.surfaceOp === 'append' &&
      (!input.ref || String(input.ref).startsWith(seq + '.'))) pending.push(event)
    if (event.type !== 'turn/start') continue
    for (const row of pending) {
      const item = original(session, row)
      if (!item || (!input.ref && offset && item.seq >= offset) || (input.ref && item.ref !== input.ref) || (input.tool && item.name !== input.tool)) continue
      const text = redact(item.text)
      const at = text.toLowerCase().indexOf(query)
      if (at < 0 || !authorize(item, seq, end)) continue
      if (input.ref) {
        const page = textPage(text, offset)
        return { tool: item.name, text: page.body, nextOffset: page.nextOffset }
      }
      records.push({ ref: item.ref, tool: item.name, excerpt: text.slice(Math.max(0, at - 64), at + 180), time: row.time })
      if (records.length >= 10) return { records, nextOffset: item.seq }
    }
    end = -1
  }
  if (input.ref) throw Error('unavailable')
  return { records }
}

type Edit = { event: HostEvent; text: string }

// Use DSH's atomic batch and shadow-price protocol in both directions. A
// failure must leave the old tool messages and the meter in agreement.
function apply(memory: ProjectMemory, session: Session, edits: Edit[]) {
  if (!edits.length) return
  const meter = memory.ctx.get('tokenMeter')
  if (!session.append || !meter?.estimateMessage) throw Error('ovbot_followup_context_unavailable')
  const inputs = edits.flatMap(({ event, text }): SurfaceEdit[] => {
    const { seq, data } = event
    const message = { ...data.message, content: [{ type: 'text', text }] }
    return [
      ['compaction/prune', { shadowedRange: { start: seq, end: seq }, shadowedSeqs: [seq],
        shadowedTokenCount: meter.estimateMessage(data.message) }],
      ['tool/result', { ...data, message }, {
        surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq }, sourceEventSeqs: [seq],
      }],
    ]
  })
  session.append(inputs)
}

export function followUpContext(memory: ProjectMemory) {

  function shorten(session: Session, force = false) {
    if (!session.surface || !session.eventAt || !session.append || !memory.ctx.get('tokenMeter')?.estimateMessage) return
    const turn = session.snapshotEvents().findLast(e => e.type === 'turn/start' || e.type === 'turn/end')
    if (turn?.type !== 'turn/start') return
    const protectedCalls = new Set<string>()
    const candidates: (Edit & { result: Archive })[] = []
    let size = 0
    for (const seq of session.surface.nodes.toReversed()) {
      const event = session.eventAt(seq)
      if (!event) return
      const text = body(event)
      if (text?.includes('"sameAsCall"')) {
        try {
          const id = JSON.parse(text).sameAsCall
          if (typeof id === 'string') protectedCalls.add(id)
        } catch { /* Plain text. */ }
      }
      const length = text === undefined ? tokens(JSON.stringify((event.data.message ?? event.data).content ?? [])) : tokens(text)
      if (seq < turn.seq && text && !protectedCalls.has(event.data.message!.toolCallId!) &&
        ((size >= recent && length >= 1024) || text.startsWith(marker))) {
        const result = original(session, event)
        if (result && (text === result.text || (text.startsWith(marker) && preview(result.text, result) !== text &&
          legacyVersion(text) === digest(result.text)))) candidates.push({ event, text, result })
      }
      size += length
    }
    if (!candidates.length) return
    // A cold previous turn can reclaim space early. Avoid rewriting a warm prefix for minor savings.
    const now = Date.now()
    const warm = session.snapshotEvents().findLast(e => e.type === 'assistant/message')?.time
    const floor = warm && now - warm < 300_000 ? threshold * 2 : threshold
    const edits = candidates.filter(c => c.text.startsWith(marker) || force || size >= floor)
    if (!edits.length) return
    const changes = edits.map(({ event, result }) => ({ event, text: preview(result.text, result) }))
    if (!force && !edits.some(e => e.text.startsWith(marker)) &&
      edits.reduce((sum, item, i) => sum + tokens(item.text) - tokens(changes[i].text), 0) < 2048) return
    apply(memory, session, changes)
  }
  return { shorten }
}

// DSH delivers schedules on the owner's durable channel. Project just the current
// run for inference, keeping the original log, receipts and host tool sandbox.
// 定时投递沿用宿主日志与审批，推理只读取本轮输入及本轮工具链。
export function isolatedMessages(session: Session, request: StreamRequest, known: (event: HostEvent) => boolean) {
  if (request.purpose === 'compaction') return
  const events = session.snapshotEvents()
  const at = events.findLastIndex(e => e.type === 'turn/start' || e.type === 'turn/end')
  if (events[at]?.type !== 'turn/start') return
  const current = events.slice(at)
  const inputs = current.filter(e => e.type === 'user/message' && !['cobot-discovery', 'runtime-context',
    'compact-checkpoint', 'ptc-mode', 'cobot-automation-updates'].includes(e.data.source?.kind ?? ''))
  const wake = inputs.find(e => e.data.source?.kind === 'schedule' && known(e))
  if (!wake || current.some(e => e.type === 'user/message' && (e.data.source?.kind === 'user' || e.data.source?.principal !== undefined))) return
  if (inputs.some(e => e.data.source?.kind === 'schedule' && !known(e))) throw Error('automation_input_unavailable')
  const ids = new Set(current.filter(e => e.type === 'user/message' && e.data.id).map(e => e.data.id))
  const start = request.messages.findLastIndex(m => m.source?.kind === 'schedule' && !!wake.data.id && m.id === wake.data.id)
  if (start < 0) throw Error('automation_input_unavailable')
  return request.messages.filter((m, i) => i >= start || m.role === 'system' || (m.id && ids.has(m.id)))
}

// The agent loop freezes both the envelope and its message array. Start one
// host stream for the detached snapshot. Never call next() on the original.
// 用对象身份识别本次重入，不给其他并发请求或工具输出特殊权限。
const detached = new WeakSet<StreamRequest>()
export const isolatedRequest = (request: StreamRequest) => detached.has(request)
export function projectRun(request: StreamRequest, messages: StreamRequest['messages']) {
  const snapshot = { ...request, messages }
  // Historical tool updates point to message IDs removed by the schedule projection.
  if (messages.length !== request.messages.length && 'toolHistory' in snapshot) delete snapshot.toolHistory
  Object.freeze(snapshot.messages)
  Object.freeze(snapshot)
  detached.add(snapshot)
  return snapshot
}
