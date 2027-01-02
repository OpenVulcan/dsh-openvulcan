import { stageBrief } from './bot-work.ts'
import { memberPrompt, silent } from './bot-prompts.ts'
import { randomUUID } from 'node:crypto'
import { check, field } from './cobot-ledger.ts'
import type { executionModel } from './cobot-execution.ts'
import type { ImageBlock } from './cobot-images.ts'
import { tokens } from './material.ts'
import { crewUsageRun, type CrewBot, type CrewGroup, type CrewMessage, type CrewStore } from './cobot-crew-store.ts'
import type { Model, ModelProgress, Tool, Request } from './model.ts'
import type { Host } from './host.ts'
import { withHistory } from './crew-context.ts'
import { historyPageTokens, searchPageSize } from './context-window.ts'
import { bounded, redact } from './redact.ts'
import type { PersonalContext } from './service.ts'

// Bundled verbatim for the composer. Only explicit mentions constrain who replies.
import { crewTargets } from '../../cobot/cobot-crew-chat.ts'
export { crewTargets }

export type CrewSkill = { name: string; description: string; workspace?: string; body?: string }
export type ActiveTask = {
  ref: string
  selected?: true
  continueRef?: string
  moreProjects?: number
  goal: string
  phase: string
  question?: string
  reviewReason?: string
  projects: { workspaceTitle: string; title?: string; status: string; checkout?: string; approval?: boolean }[]
}
type Capabilities = {
  tools: Record<string, Tool>
  personal?: PersonalContext
  respond?: (req: Request, send: Model) => ReturnType<Model>
  allowed: string[]
  origins: Set<string>
  skills?: CrewSkill[]
  sourceBusy?: boolean
  activeTasks?: ActiveTask[]
  taskRefs?: Map<number, string>
  currentModel?: ReturnType<typeof executionModel>
  continueRef?: (taskId: string) => string | undefined
  linkReply?: (id: number) => void
}
type Conversation = {
  ctx: Host
  compressing: (bot: string, active: boolean) => void
  textOnly?: boolean
  memoryInstalled?: boolean
  automationUpdates?: string
  room: string
  usageRun?: string
  members: CrewBot[]
  group?: CrewGroup
  targets: string[]
  imageMembers?: string[]
  retryTargets?: string[]
  failedMembers?: (ids: string[]) => void
  posted?: () => void
  model: Model
  signal: AbortSignal
  check: () => void
  draft: (sender: string, text: string) => void
  progress?: (sender: string, step: ModelProgress, value?: unknown) => void
  taskStatus: (id: string, bot: CrewBot) => string | undefined
  capabilities?: (bot: CrewBot, direct: boolean) => Capabilities
}

// CrewStore.search uses SQLite lower(), which folds ASCII only. Keep the
// original offsets even when Unicode lowercasing would expand a character.
function snippet(text: string, limit: number, query?: string) {
  const head = bounded(text, limit)
  if (head === text) return head
  if (!query) return bounded(head, limit - 1) + '…'
  const fold = (value: string) => value.replace(/[A-Z]/g, c => c.toLowerCase())
  const at = fold(text).indexOf(fold(query))
  const spare = limit - tokens(query) - 2
  if (at < 0 || spare < 0) return
  const left = bounded([...text.slice(0, at)].reverse().join(''), Math.floor(spare / 2))
  const start = at - left.length
  const body = bounded(text.slice(start), limit - 2)
  return (start ? '…' : '') + body + (start + body.length < text.length ? '…' : '')
}

function dialogue(messages: CrewMessage[], author: (id: string) => string, status: (id: string) => string | undefined,
  timed: boolean, refs?: Map<number, string>) {
  // Follow replies through a quoted turn, without sending persistent IDs to the model.
  const links = new Map(refs)
  if (refs?.size) for (const m of messages) {
    const ref = m.replyTo && links.get(m.replyTo)
    if (ref && !links.has(m.id)) links.set(m.id, ref)
  }
  return messages.map(m => {
    const entry = [m.viaMain ? 'assignment from main assistant' : author(m.sender), m.text]
    // A dispatch is not an unanswered chat request. Share only the current
    // status from its authorized card, never the project transcript or IDs.
    const ref = links.get(m.id)
    if (ref) entry.push('taskRef=' + ref)
    else if (m.taskId) entry.push('DSH task: ' + (status(m.taskId) ?? 'status unavailable'))
    if (timed) entry.push('time=' + m.at)
    return entry
  })
}

export async function crewReply(store: CrewStore, turn: Conversation,
  request: { id?: number; text: string; taskId?: string; scheduledAt?: string; images?: ImageBlock[];
    files?: { token: string; workspace: string; path: string }[] }) {
  const { room, members, group, signal, check: validate, draft } = turn
  const usageRun = turn.usageRun ?? crewUsageRun(room, request.id ?? randomUUID())
  const speaker = (id: string) => members.find(b => b.id === id)
  const author = (id: string) => id === 'user' ? 'owner' : id === 'reminder' ? 'scheduled reminder' : speaker(id)?.name ?? (id === 'cobot' ? 'main assistant' : 'former member')
  // A question from the coordinator has no access to a bot's private thread.
  const before = request.id ?? (room === 'cobot' ? undefined : (store.messages(room, 1)[0]?.id ?? 0) + 1)
  const notes = request.scheduledAt || room === 'cobot' || turn.memoryInstalled === false ? { text: '' } : store.note(room)
  const excerpt = bounded(notes.text, 900)
  const groupInfo = group && {
    name: group.name, goal: group.goal, stage: store.state && stageBrief(store.state, room), members: members.map(b => [b.name, b.role]),
  }
  const open = !!group && !turn.targets.length
  const targets = turn.retryTargets ?? (open
    ? members.filter(b => b.model && (!turn.imageMembers || turn.imageMembers.includes(b.id))).map(b => b.id)
    : turn.targets)
  check(targets.length, open ? 'model_unavailable' : 'invalid_input')
  const answered = new Set(targets)
  // Even a lone image-capable member or retry can choose silence. Never stream
  // an independent draft or give that member the powers of a named lead.
  const independent = open || targets.length > 1 || !!turn.retryTargets

  async function respond(bot: CrewBot, question?: { from: string; text: string }, invited?: Capabilities):
    Promise<{ text: string; origins: string[] }> {
    validate()
    const route = bot.model
    check(route, 'model_unavailable')
    const direct = !!request.id && !question && turn.targets.length === 1
    const capabilities = invited ?? turn.capabilities?.(bot, direct)
    const { tools, allowed, origins } = capabilities ?? { tools: {} as Record<string, Tool>, allowed: [], origins: new Set<string>() }
    const covered = (source: string) => capabilities?.personal?.coveredOrigins.has(source)
    const permitted = (sources: string[]) => sources.every(source => covered(source) || allowed.includes(source))
    const track = (sources: string[]) => { for (const source of sources) if (!covered(source)) origins.add(source) }
    const status = (id: string) => {
      const value = turn.taskStatus(id, bot)
      const ref = value === 'complete' && capabilities?.continueRef?.(id)
      return ref ? value + ', continueRef=' + ref : value
    }
    const personalMemory = capabilities?.personal?.input
    const render = (messages: CrewMessage[]) => dialogue(messages, author, status, !!personalMemory, capabilities?.taskRefs)
    if (!request.scheduledAt && turn.capabilities && room !== 'cobot') {
      const refs = new Map<string, number>()
      tools.ovbot_conversation_search = {
        fields: [], properties: { query: { type: 'string' } }, page: true,
        description: 'List earlier messages in this chat newest first, optionally by keyword. Use nextOffset for more matches.',
        run({ query, offset }) {
          validate()
          const term = query === undefined ? '' : field(query, 256)
          const start = Number(offset ?? 0)
          const page = store.search(room, term, before, start)
          const matches = []
          let remaining = historyPageTokens, scanned = 0
          for (const row of page.reverse()) {
            if (remaining < 540) break
            scanned++
            const sources = store.origins(row.id)
            if (!permitted(sources)) continue
            const text = snippet(row.text, 512, term)
            if (!text) continue
            track(sources)
            const ref = 'm' + (refs.size + 1)
            refs.set(ref, row.id)
            matches.push({ ref, at: row.at, message: render([{ ...row, text }])[0] })
            remaining -= tokens(text) + 24
          }
          return { matches, ...(scanned < page.length || page.length === searchPageSize ? { nextOffset: start + scanned } : {}) }
        },
      }
      tools.ovbot_conversation_read = {
        fields: ['ref'], page: true, description: 'Read original text by a ref from this turn’s conversation search. Use nextOffset unchanged for more.',
        run({ ref, offset }) {
          validate()
          const id = refs.get(ref)
          const row = id && store.messages(room, 1, id + 1)[0]
          if (!row || row.id !== id || !permitted(store.origins(row.id))) return { error: 'unavailable' }
          track(store.origins(row.id))
          const start = Number(offset ?? 0)
          const text = bounded(row.text.slice(start), historyPageTokens)
          return { text, ...(start + text.length < row.text.length && { nextOffset: start + text.length }) }
        },
      }
    }
    if (excerpt.length < notes.text.length) tools.read_note = {
      fields: [], description: 'Read the complete note for this conversation.', run: () => notes.text,
    }
    // Only a single explicitly addressed member can consult peers.
    // Invited peers cannot invite others or inherit the speaker’s workspace tools.
    if (group && !turn.textOnly && !independent && !question) {
      tools.ovbot_ask_member = {
        fields: ['name', 'question'],
        description: 'Ask a peer by exact name, once per peer. The app posts your question and their answer in the group.',
        async run(args) {
          validate()
          const other = members.find(member => member.name === args.name)
          if (!other?.model || answered.has(other.id)) return { error: 'member_unavailable' }
          const text = redact(field(args.question, 4000))
          // A question can quote evidence that the other member cannot read.
          const peer = turn.capabilities?.(other, false)
          if ([...origins].some(source => !peer?.allowed.includes(source))) return { error: 'member_unavailable' }
          for (const source of origins) peer?.origins.add(source)
          answered.add(other.id)
          store.append(room, bot.id, '@' + other.name + ' ' + text, undefined, [...origins])
          const answer = await respond(other, { from: bot.name, text }, peer)
          if (answer.origins.some(source => !allowed.includes(source))) return { error: 'answered_in_group' }
          for (const source of answer.origins) origins.add(source)
          return answer.text
        },
      }
    }
    const skills = capabilities?.skills
    const activeTasks = capabilities?.activeTasks
    if (!independent) turn.progress?.(bot.id, {})
    const executionModel = capabilities?.currentModel && await capabilities.currentModel
    validate()
    const send: Model = room === 'cobot' || request.scheduledAt ? turn.model : req => withHistory(req, {
      store, ctx: turn.ctx, room, bot: bot.id, before, allowed: permitted, track, render,
      compressing: active => turn.compressing(bot.id, active),
    }, turn.model)
    const invoke: Model = capabilities?.respond ? req => capabilities.respond!(req, send) : send
    const result = await invoke({
      kind: 'chat', route, signal, check: validate, tools,
      usageOrigin: { bot: bot.id, room, run: usageRun, ...(request.scheduledAt && { purpose: 'followup' }),
        ...(request.taskId && { task: request.taskId }) },
      system: memberPrompt({ open, personal: !!personalMemory, multiple: turn.targets.length > 1, direct,
        skills: !!skills?.length, task: room === bot.id && !!request.id, tools, question: !!question }),
      ...(!question && request.images?.length && { images: request.images }),
      draft: independent ? undefined : text => { if (!signal.aborted) draft(bot.id, text) },
      update: request.id && !independent ? text => {
        validate()
        // Group questions are posted by ovbot_ask_member. Keep tool preambles transient.
        if (!group) store.append(room, bot.id, redact(field(text, 24000)), undefined, [...origins], undefined, request.id)
        draft(bot.id, '')
      } : undefined,
      progress: independent ? undefined : (step, value) => turn.progress?.(bot.id, step, value),
      input: {
        self: { name: bot.name, role: bot.role || undefined, instructions: bot.instructions || undefined },
        group: groupInfo,
        note: excerpt || undefined,
        ...(skills?.length && { skills }),
        ...(capabilities?.sourceBusy && { sourceBusy: true }),
        ...(activeTasks?.length && { activeTasks }),
        ...(executionModel && { executionModel }),
        ...(turn.automationUpdates && { automationUpdates: turn.automationUpdates }),
        ...(personalMemory && { personalMemory }),
        now: new Date().toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        scheduledAt: request.scheduledAt, owner: request.text,
        ...(request.files?.length && { files: request.files.map(({ token, workspace, path }) => ({ token, workspace, path })) }),
        question,
      },
    })
    validate()
    const text = redact(field(result.text, 24000))
    if (open && text === silent) return { text: '', origins: [] }
    // Scheduled delivery is committed atomically with its DSH receipt.
    if (request.id) {
      const reply = store.append(room, bot.id, text, undefined, [...origins], undefined, group ? undefined : request.id)
      capabilities?.linkReply?.(reply.id)
      if (independent) turn.posted?.()
    }
    if (!independent) draft(bot.id, '')
    return { text, origins: [...origins] }
  }

  const run = (id: string) => {
    const bot = speaker(id)
    check(bot, 'conflict')
    return respond(bot)
  }
  if (!independent) return run(targets[0])

  const todo = [...targets]
  const missing: string[] = []
  let failure: unknown
  let reply: Awaited<ReturnType<typeof respond>> | undefined
  await Promise.all(Array.from({ length: Math.min(3, todo.length) }, async () => {
    while (todo.length && !signal.aborted) {
      const id = todo.shift()!
      try {
        const result = await run(id)
        if (result.text || !reply) reply = result
      } catch (error) {
        missing.push(id)
        failure ??= error
      }
    }
  }))
  validate()
  if (missing.length) {
    turn.failedMembers?.(missing)
    throw failure
  }
  check(reply, 'invalid_input')
  return reply
}
