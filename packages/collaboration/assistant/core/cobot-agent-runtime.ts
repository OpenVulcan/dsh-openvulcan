import { receipt } from './worker.ts'
import { surfaceLease, inSurface, type surfaceRequest } from '../../tool-access.ts'
import { botReference } from '../../../usage/bot-reference.ts'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { check } from './cobot-ledger.ts'
import { createCrewSession, crewAgentSource as sourceKind, crewSessions } from './cobot-crew-sessions.ts'
import { crewUsageKind } from './crew-usage.ts'
import { nativePrompt } from './bot-prompts.ts'
import { messageText, registerConditionalTool, workspaceRegistry, type Agent, type Execution, type HostEvent, type Message, type Session } from './host.ts'
import { currentTurn, openApprovals, type Live } from './cobot-projects.ts'
import { modelErrorCode } from './model-errors.ts'
import type { Request } from './model.ts'
import type { ProjectMemory } from './service.ts'
import type { CrewBot } from './cobot-crew-store.ts'
import type { Args } from './cobot-schedule.ts'
import { digest } from './domain.ts'

type Workspace = { id: string; path: string; title: string }
type Binding = { surface?: ReturnType<typeof surfaceRequest>; room: string; bot: CrewBot; workspace: Workspace; revision: string; skillIds: string[] }
type Turn = Binding & {
  agent: Live
  input: Message
  request: Request
  refresh: () => void
  selectedTools?: Set<string>
  catalog?: string[]
  loaded?: Set<string>
  valid: () => boolean
}

// A host may inject context between steps. Never accept a second owner,
// delegated task or scheduled request as part of the room's reply.
function foreign(input: Message, message: Message) {
  const source = message.source
  return message.id !== input.id && (!source?.kind || source.principal !== undefined ||
    ['user', 'goal', 'schedule', 'cobot', sourceKind].includes(source.kind))
}

// These are regular, inspectable DSH workspace sessions. Reuse only an idle,
// unmodified session owned by the same room, speaker and authority snapshot.
// A direct user edit in DSH invalidates reuse, as do changes to the roster.
export function crewAgentRuntime(memory: ProjectMemory) {
  const { ctx } = memory
  const sessions = crewSessions(memory)
  const lease = surfaceLease<Session>()
  const active = new Map<string, Turn>()
  type Checkpoint = { sessionId: string; revision: string; seq: number }
  const cache = new Map<string, Checkpoint>()
  const cliKey = (room: string) => 'crewCLI:' + room
  const lookup = (scope?: object) => {
    const agent = scope as Agent | undefined
    const turn = agent && active.get(agent.id)
    return turn && turn.agent === agent && turn.valid() ? turn : undefined
  }
  // Workspace sessions are inspectable outside CoBot. Only bridge the
  // public group consultation. Never expose private notes, history or
  // connector reads, or attach room tools to an ordinary DSH turn.
  if (ctx.tools) registerConditionalTool(ctx, {
    name: 'ovbot_ask_member', description: 'Ask another group member by name. The question and response are posted in the group.',
    parameters: { type: 'object', required: ['name', 'question'], additionalProperties: false,
      properties: { name: { type: 'string' }, question: { type: 'string' } } },
    output: { schema: { type: 'string' }, render: (_: unknown, text: string) => [{ type: 'text', text }] },
    async execute(args: Record<string, string>, exec: Execution) {
      const turn = lookup(exec.agent)
      const peer = turn?.request.tools?.ovbot_ask_member
      check(turn && peer && !exec.signal?.aborted, 'revoked')
      const reply = await peer.run(args)
      check(turn.valid() && !exec.signal?.aborted, 'revoked')
      return JSON.stringify(reply)
    },
  }, agent => !!lookup(agent)?.request.tools?.ovbot_ask_member)
  if (ctx.tools) registerConditionalTool(ctx, {
    name: 'ovbot_find_tools', description: 'Search available MCP tool names by keyword. Selected definitions become available on your next step. Use the original tool to execute.',
    parameters: { type:'object', required:['query'], additionalProperties:false, properties:{ query:{type:'string',maxLength:100} } },
    output: {schema:{ type:'string' },render: (_: unknown, text: string) => [{type:'text',text}]},
    async execute(args: Record<string,string>, exec: Execution) {
      const turn = lookup(exec.agent)
      check(turn?.catalog && turn.loaded && !exec.signal?.aborted && typeof args.query === 'string', 'revoked')
      const names = selectMcp(turn.catalog, args.query)
      for (const name of names) turn.loaded.add(name)
      return JSON.stringify(names)
    }
  }, agent => !!lookup(agent)?.catalog)
  ctx.systemPrompt?.section({
    name: 'ovbot:crew', order: 26, interpolate: false,
    text: ({ agent }: { agent?: Agent } = {}) => {
      const turn = lookup(agent)
      if (!turn) return ''
      const { bot, request } = turn
      const { group, files } = request.input as { group?: unknown; files?: unknown }
      const target = turn.surface
      return nativePrompt({ name: bot.name, role: bot.role, group, files }) + (target
        ? '\nUse only the selected ' + (target.server ?? target.family) + ' tools for this task. Report actual results, never claim success without evidence. Do not substitute another agent.' : '')
    },
  })
  function guard(agent: Agent, name?: string) {
    const turn = active.get(agent.id)
    if (!turn) return
    if (agent !== turn.agent || !turn.valid() ||
        (name && ctx.get('openvulcanBotAccess')?.tool?.(turn.bot.id, name) === false) || (turn.surface && (!name || !turn.selectedTools?.has(name))))
      return 'Unavailable for this OpenVulcan Bot conversation.'
    if (name?.startsWith('mcp__browser-') && !turn.surface?.server) return 'Select a browser profile with /browser @profile.'
    if (name) return lease.acquire(agent.session, name)
  }
  function admit(agent: Agent, messages: Message[]) {
    const turn = active.get(agent.id)
    // A persisted inbox item after a crash must never acquire fresh authority.
    if (!turn) return !messages.some(m => m.source?.kind === sourceKind)
    return turn.agent === agent && turn.valid() && !messages.some(m => foreign(turn.input, m))
  }
  function event(session: Session, e: HostEvent) {
    if (e.type === 'turn/end' && !e.sourceEventSeqs?.length && typeof e.surfaceOp !== 'object') lease.release(session)
    const turn = active.get(session.id)
    if (!turn || turn.agent.session !== session || typeof e.surfaceOp === 'object' || turn.request.signal.aborted) return
    const { request } = turn
    if (e.type === 'tool/call') request.progress?.({ name: e.data.name, callId: e.data.callId })
    if (e.type === 'tool/result') request.progress?.({ callId: e.data.message?.toolCallId ?? e.data.message?.source?.callId ?? e.data.callId,
      result: e.data.error || e.data.message?.isError ? 'failed' : 'done' })
    if (e.type === 'assistant/message' && e.data.message && !e.sourceEventSeqs?.length && turn.valid())
      request.draft?.(messageText(e.data.message))
    if (e.type === 'approval/asked' || e.type === 'approval/decided' || e.type === 'tool/call') turn.refresh()
  }
  function approvalCurrent(room: string, args: Args) {
    const turn = typeof args.sessionId === 'string' && active.get(args.sessionId)
    if (!turn || turn.room !== room || args.taskId !== undefined || !turn.valid() ||
      !memory.writable(turn.agent.session) || typeof args.callId !== 'string' || !args.callId) return false
    const events = currentTurn(turn.agent)
    const input = events.find(e => e.type === 'user/message' && e.data.id === turn.input.id)
    const call = events.find(e => e.type === 'tool/call' && e.data.callId === args.callId && e.data.name === args.toolName)
    const ask = openApprovals(events)?.find(e => e.data.callId === args.callId && e.data.toolName === args.toolName)
    return !!(input && call && ask && input.seq < call.seq && call.seq < ask.seq &&
      [input, call, ask].every(e => !e.sourceEventSeqs?.length && typeof e.surfaceOp !== 'object'))
  }

  async function run(binding: Binding, request: Request, text: string, refresh: () => void, issued: () => void) {
    const { room, bot, workspace } = binding
    const { signal, route } = request
    const controller = ctx.get('sessionController')
    const preset = ctx.get('agentPresets')
    check(controller?.create && controller.resolveAgent && preset?.presetForSession, 'model_unavailable')
    const server = binding.surface?.family === 'localAgent' && room === bot.id ? binding.surface.server : undefined
    const key = JSON.stringify([room, bot.id, workspace.id, server])
    const revision = digest(JSON.stringify([binding.revision, workspace.path, route, binding.surface]))
    request.check()
    const entry = server ? memory.state.write(() => {
      const saved = memory.state.get<Record<string, Checkpoint>>(cliKey(room), {})
      const match = saved[key]
      delete saved[key]
      memory.state.set(cliKey(room), saved)
      return match
    }) : cache.get(key)
    cache.delete(key)
    const registry = workspaceRegistry(ctx)
    const live = () => registry?.get(workspace.id)
    const row = live()
    check(row?.path === workspace.path && (!row.status || await row.status() === 'ok'), 'workspace_unavailable')
    request.check()
    let prior: Live | undefined
    if (entry?.revision === revision) {
      if (!server) prior = ctx.agents.get(entry.sessionId) as Live | undefined
      else {
        // A resumable CLI session must still belong to this exact Bot, provider and server.
        // CLI 续接同时核对原助手、模型、服务器和原会话日志位置。
        const owned = sessions.owner(room, entry.sessionId)
        if (owned?.path === workspace.path && owned.workspace === workspace.id && owned.cursor === entry.seq - 1 &&
            live()?.sessionIds?.includes(entry.sessionId) && memory.permits(entry.sessionId)) {
          const candidate = (await controller.resolveAgent(entry.sessionId))?.agent as Live | undefined
          request.check()
          if (candidate?.id === entry.sessionId && candidate.session.header.createdAt === owned.created &&
              candidate.session.snapshotEvents().findLast(e => e.type === 'user/message')?.data.source?.kind === sourceKind)
            prior = candidate
        }
      }
    }
    const idle = (agent: Live) => agent.status !== 'running' && !agent.inbox?.nextTurn.length && !agent.inbox?.nextStep.length
    const bound = (agent: Live) => ctx.agents.get(agent.id) === agent && memory.permits(agent.id) &&
      preset.presetForSession(agent.session) === 'standard' && ctx.workingDirectory.get(agent.session) === workspace.path &&
      live()?.path === workspace.path && live()?.sessionIds?.includes(agent.id)
    let target: Live
    if (prior && prior.session.seq === entry?.seq && idle(prior) && bound(prior)) target = prior
    else {
      const sessionId = randomUUID()
      const create = () => controller.create({ sessionId, workspaceId: workspace.id, agentPreset: 'standard' })
      const result = room === bot.id ? await createCrewSession(memory, sessionId, workspace, create, 'standard') : await create()
      check(result?.sessionId === sessionId, 'model_unavailable')
      target = (await controller.resolveAgent(sessionId))?.agent
      check(target?.id === sessionId && target.session.id === sessionId &&
        !target.session.snapshotEvents().some(e => e.type === 'turn/start'), 'model_unavailable')
      if (room === bot.id) sessions.created(room, workspace, target.session)
    }
    request.check()
    check(bound(target) && idle(target) && target.model?.select && target.whenIdle && target.ctx?.tools?.restrict, 'model_unavailable')
    target.model.select(route)
    const sameRoute = () => {
      const current = target.model?.current()
      return current?.model === route.model && current.provider === route.provider
    }
    check(sameRoute(), 'model_changed')
    const sdk = createRequire(ctx.get('profileContext').installAnchor)('@deepseek-ai/dsh-llm')
    const input: Message = sdk.createUserMessage({ source: { kind: sourceKind,
      botRef: botReference(request.usageOrigin?.run), botKind: crewUsageKind(room, bot.id, request.usageOrigin?.task) },
      content: [{ type: 'text', text }, ...request.images ?? []] })
    const valid = () => {
      try {
        request.check()
        return !signal.aborted && sameRoute() && bound(target) && !currentTurn(target).some(e =>
          e.type === 'user/message' && foreign(input, e.data))
      } catch { return false }
    }
    const turn: Turn = { ...binding, agent: target, request, input, valid, refresh }
    const deny = ['ovmemory_note', 'ovmemory_skill', 'ovmemory_read', 'ovmemory_search', 'ovbot_conversation_search']
    const names = target.ctx.tools.getAll?.(target).map(t => t.name) ?? []
    const allowed = (name: string) => (binding.surface ? inSurface(name, binding.surface) : !name.startsWith('mcp__browser-')) &&
      ctx.get('openvulcanBotAccess')?.tool?.(bot.id, name) !== false
    const catalog = names.filter(n => n.startsWith('mcp__') && allowed(n))
    if (!binding.surface && catalog.length > 12 && allowed('ovbot_find_tools')) {
      turn.catalog = catalog
      turn.loaded = new Set()
    }
    if (binding.surface) {
      turn.selectedTools = new Set(names.filter(allowed))
      check(turn.selectedTools.size, 'unavailable')
    }
    deny.push(...names.filter(name => name !== 'run_code' && !allowed(name)))
    const release = target.ctx.tools.restrict({ deny })
    const cancel = () => {
      if (input.id) target.inbox?.remove(input.id)
      if (currentTurn(target).some(e => e.type === 'user/message' && e.data.id === input.id))
        target.cancel({ kind: 'user' }, { keepInbox: true })
    }
    const start = target.session.seq ?? target.session.snapshotEvents().length
    active.set(target.id, turn)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      check(valid(), 'revoked')
      issued()
      target.followup(input)
      refresh()
      await target.whenIdle()
      request.check()
      const events = target.session.snapshotEvents(start)
      const end = events.find(e => e.type === 'turn/end')
      check(valid() && events.filter(e => e.type === 'turn/start').length === 1 &&
        events.some(e => e.type === 'user/message' && e.data.id === input.id && !e.sourceEventSeqs?.length) &&
        !events.some(e => e.type === 'user/message' && foreign(input, e.data)), 'model_tool_failed')
      if (end?.data.reason?.kind !== 'completed') throw Error(modelErrorCode(end?.data.reason?.error))
      const last = events.findLast(e => e.type === 'assistant/message' && e.seq < end.seq &&
        !e.sourceEventSeqs?.length && typeof e.surfaceOp !== 'object')
      const answer = last?.data.message && messageText(last.data.message).trim()
      check(answer && !last?.data.message?.content?.some(b => b.type === 'tool-call'), 'incomplete_response')
      if (turn.selectedTools) {
        // A model response alone cannot certify that the selected local agent actually ran.
        // 指定外部执行器时，必须收到所选工具的真实调用与成功回执。
        const observed = events.filter(e => !e.sourceEventSeqs?.length && typeof e.surfaceOp !== 'object' && e.seq < end.seq)
        check(observed.some(e => (e.type === 'tool/call' || e.type === 'tool/ptc-dispatch') &&
          e.data.name && turn.selectedTools!.has(e.data.name)) && receipt(events.filter(e => e.seq < end.seq), 'ok').outcome === 'complete', 'model_tool_failed')
      }
      check(await ctx.get('sessions')?.flush?.(target.session) !== false && valid(), 'model_tool_failed')
      if (room === bot.id) sessions.completed(room, target.session)
      if (target.session.seq !== undefined) {
        const checkpoint = { sessionId: target.id, seq: target.session.seq, revision }
        if (server) memory.state.write(() => {
          const saved = memory.state.get<Record<string, Checkpoint>>(cliKey(room), {})
          memory.state.set(cliKey(room), Object.fromEntries([...Object.entries(saved), [key, checkpoint]].slice(-16)))
        })
        else cache.set(key, checkpoint)
      }
      return { text: answer }
    } finally {
      signal.removeEventListener('abort', cancel)
      active.delete(target.id)
      lease.release(target.session)
      release()
      refresh()
    }
  }
  return { run, admit, guard, event, approvalCurrent, claim: lease.acquire,
    declarations(id:string, tools:{name:string}[]) {
      const turn = active.get(id)
      if (!turn?.catalog || !turn.loaded || !turn.valid() || !tools.some(t=>t.name === 'ovbot_find_tools')) return
      const visible = tools.filter(t => !t.name.startsWith('mcp__') || turn.loaded!.has(t.name))
      if (visible.length !== tools.length) return visible
    },
    clear(room?: string) {
      if (!room) {
        cache.clear()
        memory.state.db.prepare("DELETE FROM settings WHERE key GLOB 'crewCLI:*'").run()
        return
      }
      memory.state.set(cliKey(room), undefined)
      for (const key of cache.keys()) if (JSON.parse(key)[0] === room) cache.delete(key)
    },
    usage: (id: string) => active.get(id)?.request.usageOrigin,
    skillIds(agent: Agent) {
      if (active.has(agent.id)) return lookup(agent)?.skillIds ?? []
    },
    // Native turns have no general memory access. Only DSH skill lookups
    // and the source checks for those lookups may use this existing binding.
    skillScope(agent: Agent) {
      const turn = lookup(agent)
      if (!turn || !memory.permissions(agent)) return
      const scope = memory.projects.boundId(turn.workspace.path) ?? 'global'
      return memory.active(scope) ? scope : undefined
    },
    session(room: string) {
      const turn = [...active.values()].find(t => t.room === room && t.valid())
      if (turn) return { sessionId: turn.agent.id, workspaceTitle: turn.workspace.title, title: turn.bot.name }
    } }
}

export function selectMcp(names: string[], query: string) {
  const terms = query.toLowerCase().split(/[\s_]+/).filter(Boolean)
  return names.filter(name => terms.every(t => name.toLowerCase().includes(t)))
    .sort((a,b) => Number(b === query) - Number(a === query)).slice(0,8)
}
