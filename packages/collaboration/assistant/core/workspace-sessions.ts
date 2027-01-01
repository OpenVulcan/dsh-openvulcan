import { human } from './conversation-search.ts'
import { messageText, workspaceRegistry } from './host.ts'
import { redact } from './redact.ts'
import type { ProjectMemory } from './service.ts'

type Summary = {
  sessionId: string; cwd?: string; parentSessionId?: string; origin?: string; updatedAt: number
  blank: boolean; running: boolean; projections?: { values: { title?: { title: string } } }
}
export type WatchLookup = () => { id: string; path: string; enabled: boolean; auto: boolean; rows: {sessionId: string}[] }[]
type Access = {
  watch?: WatchLookup
  workspaces(): { id: string; path: string }[]
  track(path: string): void
  reader?: string
  selected?: string
}

export { sessionGuide } from './bot-prompts.ts'
const messageSize = 1200
const listSize = 25
const readSize = 10
const privatePrefix = 'assistantPrivate:'

export function privateSessionEvent(event: { type: string; data: { source?: { kind?: string } } }) {
  return event.type === 'workspace-root/change' || (event.type === 'user/message' &&
    ['cobot-crew-agent', 'openvulcan-task', 'cobot'].includes(event.data.source?.kind ?? ''))
}

export function markPrivate(memory: ProjectMemory, id: string) {
  if (!memory.state.get(privatePrefix + id, false)) memory.state.set(privatePrefix + id, true)
}
export const sessionFields = {
  action: { type: 'string', enum: ['list', 'read', 'watch'] }, workspace: { type: 'string' }, sessionId: { type: 'string' },
  query: { type: 'string' }, message: { type: 'string' },
}

// Read the sidebar's projection without opening agents or building a memory index.
// 会话列表使用宿主侧栏投影，读取正文时才加载指定会话。
export async function workspaceSessions(memory: ProjectMemory, access: Access,
  args: Record<string, unknown>, valid: () => boolean, signal: AbortSignal) {
  if (!valid()) throw Error('owner_request_required')
  const { selected } = access
  const offset = args.offset ?? 0
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || !['list','read','watch'].includes(String(args.action)) ||
    (args.action === 'read' && typeof args.sessionId !== 'string')) throw Error('invalid_input')
  if ((args.query !== undefined && (args.action !== 'list' || typeof args.query !== 'string' || args.query.length > 256)) ||
    (args.message !== undefined && (args.action !== 'read' || typeof args.message !== 'string' || !/^\d+$/.test(args.message))))
    throw Error('invalid_input')
  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
  const grant = () => access.workspaces().filter(w => (!selected || selected === w.id) &&
    (args.workspace === undefined || args.workspace === w.id))
  const initial = grant()
  if (!initial.length) {
    if (args.action === 'read' || args.workspace !== undefined) throw Error('workspace_unavailable')
    return { workspaces: [], sessions: [] }
  }
  const { ctx } = memory
  const { items }: { items: Summary[] } = await ctx.get('sessionController').list({}, signal)
  const validate = () => {
    signal.throwIfAborted()
    if (!valid()) throw Error('revoked')
    const current = grant()
    const registry = workspaceRegistry(ctx)
    const archived = new Set<string>(registry.archivedSessionIds)
    const roots = new Map<string, typeof initial[number]>()
    const erased = new Set<string>()
    const privateSessions = new Set(memory.state.db.prepare(`SELECT id FROM ovbot_crew_sessions
      UNION ALL SELECT substr(key, ?) AS id FROM settings WHERE key GLOB ?`)
      .all(privatePrefix.length + 1, privatePrefix + '*').map(row => row.id))
    for (const range of memory.ranges('global')) erased.add(range.sessionId)
    for (const w of initial) {
      const row = registry.get(w.id)
      if (!current.some(g => g.id === w.id && g.path === w.path) || row?.path !== w.path) throw Error('revoked')
      const scope = memory.projects.boundId(w.path)
      if (memory.files.pending('global') || (scope && memory.files.pending(scope))) continue
      if (scope) for (const range of memory.ranges(scope)) erased.add(range.sessionId)
      for (const id of row.sessionIds) roots.set(id, w)
    }
    return (row: Summary) => {
      const id = row.sessionId, w = roots.get(id)
      if (!w || row.blank || row.cwd !== w.path || row.parentSessionId || row.origin === 'subagent' ||
        archived.has(id) || privateSessions.has(id) || erased.has(id) || !memory.permits(id) || access.reader === id ||
        memory.cobot?.isCoBot(id) || memory.cobot?.crewUsage(id) || memory.cobot?.taskId(id)) return
      const live = ctx.agents.get(id)
      if (live && (ctx.workingDirectory.get(live.session) !== w.path || memory.foreignTurn.has(live))) return
      return w
    }
  }
  const allowed = validate()
  if (args.action === 'watch') {
    const ids = new Set(items.filter(allowed).map(r => r.sessionId))
    const rows = (access.watch?.() ?? []).flatMap(w => {
      if (!w.enabled || !initial.some(g => g.id === w.id && g.path === w.path)) return []
      access.track(w.path)
      return w.rows.filter(row => ids.has(row.sessionId)).map(row => ({ workspace: w.id, auto: w.auto, ...row }))
    })
    return { feedback: rows.slice(offset, offset + listSize), nextOffset: offset + listSize < rows.length ? offset + listSize : undefined }
  }
  if (args.action === 'list') {
    const matches = items.flatMap(row => {
      const w = allowed(row)
      if (!w) return []
      const title = redact(row.projections?.values.title?.title ?? '').slice(0, 160)
      if (query && !title.toLowerCase().includes(query)) return []
      return [{ workspace: w.id, sessionId: row.sessionId, updatedAt: row.updatedAt, running: row.running,
        title, content: 'unchecked' }]
    })
    const sessions = matches.slice(offset, offset + listSize)
    for (const w of initial) access.track(w.path)
    return { workspaces: initial.map(w => w.id), sessions, total: matches.length,
      nextOffset: offset + sessions.length < matches.length ? offset + sessions.length : undefined }
  }
  const row = items.find(item => item.sessionId === args.sessionId)
  if (!row || !allowed(row)) throw Error('session_unavailable')
  if (!ctx.agents.get(row.sessionId)) {
    await memory.history.checkReadSize(row.sessionId)
    if (!validate()(row)) throw Error('session_unavailable')
  }
  const session = await memory.history.session(row.sessionId)
  const w = validate()(row)
  if (!w || !session || session.id !== row.sessionId || session.header.cwd !== w.path || session.header.parentSession ||
    session.header.origin === 'subagent') throw Error('session_unavailable')
  const events = session.snapshotEvents(session.inheritedEventCount)
  if (events.some(privateSessionEvent)) {
    // Older summaries lack origin flags. Never offer a rejected internal session again.
    // 旧会话的摘要缺少来源标记，确认属于内部执行后不再列出。
    markPrivate(memory, row.sessionId)
    throw Error('session_unavailable')
  }
  // Exclude remote, synthetic and tool turns, including any assistant replies to them.
  const messages: { role: string; text: string; seq: number }[] = []
  let startOfTurn = 0, local = false, excluded = false
  for (const e of events) {
    if (e.type === 'turn/start' || e.type === 'turn/end') {
      startOfTurn = messages.length
      local = excluded = false
    }
    if (excluded) continue
    if (e.type === 'user/message') {
      const source = e.data.source
      if (source?.principal !== undefined || (source?.kind === 'user' && !human(e)) ||
        ['schedule', 'goal'].includes(source?.kind ?? '')) {
        messages.length = startOfTurn
        excluded = true
        continue
      }
      // DSH inserts runtime, skill and time context between the prompt and the reply.
      // 忽略宿主附加的上下文，保留同一轮中用户问题与回复的对应关系。
      if (!human(e)) continue
      local = true
    }
    if (!local || (e.type !== 'user/message' && e.type !== 'assistant/message')) continue
    const text = messageText(e.type === 'user/message' ? e.data : e.data.message)
    if (text) messages.push({ role: e.type === 'user/message' ? 'user' : 'assistant', text, seq: e.seq })
  }
  function project(m: typeof messages[number], from = 0) {
    const text = redact(m.text)
    if (from > text.length || (from && /[\udc00-\udfff]/.test(text.charAt(from)))) throw Error('invalid_input')
    let end = Math.min(text.length, from + messageSize)
    if (end < text.length && /[\udc00-\udfff]/.test(text.charAt(end))) end--
    return { ...m, text: text.slice(from, end), ...(end < text.length && {
      truncated: true, continuation: { action: 'read', sessionId: row!.sessionId, message: String(m.seq), offset: end },
    }) }
  }
  access.track(w.path)
  if (args.message !== undefined) {
    const selectedMessage = messages.find(m => String(m.seq) === args.message)
    if (!selectedMessage) throw Error('message_unavailable')
    return { workspace: w.id, sessionId: row.sessionId, messages: [project(selectedMessage, offset)] }
  }
  const end = Math.max(0, messages.length - offset)
  const start = Math.max(0, end - readSize)
  return { workspace: w.id, sessionId: row.sessionId, messages: messages.slice(start, end).map(m => project(m)),
    ...(!messages.length && { reason: 'no_local_dialogue' }), nextOffset: start ? offset + end - start : undefined }
}
