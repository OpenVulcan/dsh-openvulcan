import { createRequire } from 'node:module'
import { registerCoBot } from './cobot.ts'
import { isolatedMessages, isolatedRequest, projectRun } from './cobot-followup-context.ts'
import { checkReferences, projectTools, pruneTools, shouldMoveContext, type Experiments } from './cobot-context.ts'
import { contextSafety } from './context-safety.ts'
import type { StreamRequest } from './usage-metrics.ts'
import { contextKind } from './conversation-search.ts'
import {
  afterStepStart, emptyProjection, messageText, movedContextKind, surfaceContext,
  type Agent, type Host, type HostEvent, type Message, type Session,
} from './host.ts'
import { registerMemoryTools } from './memory-tools.ts'
import { registerLearnedSkills, trackSkillCatalog } from './learned-skills.ts'
import { hostModel, type RecordCall, type Sdk } from './model.ts'
import { instructions } from './prompts.ts'
import { ProjectMemory } from './service.ts'
import { registerUI } from './ui.ts'

export const name = 'openvulcan-assistant'
export const inject = ['agents', 'workingDirectory', 'tools', 'systemPrompt', 'llm']

export function registerContext(ctx: Host, memory: ProjectMemory, sdk: Sdk, experiments: Experiments = {}) {
  const safety = contextSafety(memory, sdk)
  const admission = new WeakSet<Agent>()
  const { foreignTurn } = memory
  ctx.systemPrompt.section({
    name: 'ovbot-memory:instructions',
    order: 20,
    interpolate: false,
    text: ({ agent }: { agent?: Agent } = {}) => {
      try {
        return agent && memory.scope(agent) ? instructions : ''
      } catch {
        return ''
      }
    },
  })
  // A marker respects the host's runtime-context switch. No memory content
  // enters DSH's append-only runtime snapshots or system-prompt deltas.
  ctx.systemPrompt.context({ name: contextKind, order: 20, interpolate: false, text: () => memory.settings().enabled ? 'OpenVulcan Bot' : '' })
  ctx.on('system-prompt/assemble', async (_assembly, { agent }, next) => {
    const result = await next()
    if (agent && result.contexts.some((item: { name: string }) => item.name === contextKind)) admission.add(agent)
    else if (agent) admission.delete(agent)
    return result
  })
  const moves = new WeakMap<Session, number>()
  ctx.on('session/event', (session: Session, event: HostEvent) => {
    if (event.type !== 'step/start' || !moves.has(session)) return
    const seq = moves.get(session)
    moves.delete(session)
    afterStepStart(ctx, session, event, (turn, step) => {
      const prior = surfaceContext(session, contextKind)
      // Compaction, withdrawal or a newer edit may have replaced the node.
      if (!prior || prior.seq !== seq || memory.stop.signal.aborted) return
      const message = sdk.createUserMessage({ source: { kind: contextKind }, content: prior.data.content })
      session.append!([
        emptyProjection(sdk, movedContextKind, turn, step, [prior.seq]),
        ['user/message', message, { surfaceOp: 'append' }],
      ])
    })
  })
  function refresh(agent: Agent, allowed: boolean, inject: boolean) {
    const session = agent.session
    const prior = surfaceContext(session, contextKind)
    if (!inject && !prior) return
    let text = ''
    try {
      if (allowed) text = memory.context(agent, memory.trackSources)
    } catch (error) {
      memory.warn(error, 'global', 'context', agent.id)
    }
    if (!prior && !text) return
    if (prior && messageText(prior.data) === text) return
    const message = sdk.createUserMessage({
      source: { kind: text ? contextKind : 'cobot-withdrawn' },
      content: [{ type: 'text', text: text || 'Previous OpenVulcan Bot context withdrawn.' }],
    })
    if (!prior) return message
    // Refresh in place before compaction, even for a rejected or empty step.
    // Only the optional move to the end of the prefix needs an open step.
    const seq = session.seq
    session.append!('user/message', message, {
      surfaceOp: { op: 'replace', startSeq: prior.seq, endSeq: prior.seq },
      sourceEventSeqs: [prior.seq],
    })
    if (text && seq !== undefined && typeof sdk.createDeveloperMessage === 'function' && shouldMoveContext(session, seq))
      moves.set(session, seq)
  }

  // DSH may summarize inside next(), before committing the claimed input.
  // Inspect both sides, including request-error overflow recovery.
  ctx.on('agent/pre-step', async ({ agent, signal, step, messages, modelSelection }, next) => {
    if (!agent || signal?.aborted) return next()
    moves.delete(agent.session)
    const prepare = (input: Message[], first = false) => {
      const previous = foreignTurn.has(agent)
      if (first) foreignTurn.delete(agent)
      if (input.some(m => m.source?.principal !== undefined)) foreignTurn.add(agent)
      const foreign = foreignTurn.has(agent)
      if (previous !== foreign) memory.skills.changed?.()
      const allowed = admission.has(agent) && !foreign
      safety.prepare(agent, allowed, modelSelection?.provider, foreign)
      return allowed
    }
    const before = prepare(messages, step === 1)
    const history = memory.cobot?.isCoBot(agent.id) ? memory.cobot.followUpHistory : undefined
    if (history && step === 1 && safety.cobotAccess(agent)) history.shorten(agent.session)
    refresh(agent, before, false)
    if (experiments.prune === true) pruneTools(memory, agent.session)
    const decision = await next()
    if (decision.kind !== 'enter' || signal?.aborted || (step === 1 && !decision.messages.length)) return decision
    const after = prepare(decision.messages)
    await trackSkillCatalog(memory, agent, decision.messages)
    projectTools(memory, agent.session, experiments)
    const message = refresh(agent, after, true)
    return message ? { ...decision, messages: [message, ...decision.messages] } : decision
  }, { prepend: true })

  ctx.on('agent/request-error', async ({ agent }, next) => {
    const decision = await next()
    if (agent && decision?.kind === 'retry') {
      safety.prepare(agent, admission.has(agent))
      projectTools(memory, agent.session, experiments)
    }
    return decision
  }, { prepend: true })

  ctx.on('llm/stream', (request: StreamRequest, next: () => AsyncIterable<unknown>) => {
    if (!request.sessionId && !request.messages.some(m => m.source?.kind === contextKind)) return next()
    return (async function* () {
      const confirm = safety.check(request)
      if (request.sessionId && !request.purpose && request.tools && !isolatedRequest(request)) {
        const tools = memory.cobot?.crewDeclarations?.(request.sessionId, request.tools)
        if (tools) {
          confirm?.()
          yield* ctx.get('llm').stream(projectRun({ ...request, tools }, request.messages))
          return
        }
      }
      if (request.sessionId && memory.cobot?.isCoBot(request.sessionId)) {
        const agent = ctx.agents.get(request.sessionId)
        const project = agent && !isolatedRequest(request) && !request.purpose
        let input = project ? isolatedMessages(agent.session, request, memory.cobot.knownDelivery) : undefined
        if (project && !input) {
          const note = memory.cobot.pinnedGuidance(agent)
          const owner = note && request.messages.findLast(m => m.role === 'user' && m.source?.kind === 'user' && m.source.principal === undefined)
          if (owner) input = request.messages.map(m => m !== owner ? m :
            { ...m, content: [{ type: 'text', text: note + '\n' }, ...m.content] })
        }
        if (input) {
          confirm?.()
          yield* ctx.get('llm').stream(projectRun(request, input))
          return
        }
        checkReferences(request.messages)
      }
      yield* next()
      // Abort the summarizer before it can persist a stale checkpoint.
      if (request.purpose === 'compaction') {
        confirm?.()
        safety.check(request)
      }
    })()
  }, { prepend: true })
}

// One profile and one authorization boundary. Disabling a feature only disposes its own hooks.
// 两个组件共用原有档案和授权边界，各自在自己的插件作用域内注册和撤销。
export function assistantRuntime(ctx: Host, config: { experiments?: Experiments; record?: RecordCall } = {}) {
  let shared: ProjectMemory | undefined
  const experiments = config.experiments ?? {}
  function acquire() {
    if (shared) return shared
    const profile = ctx.get('profileContext')
    const sdk = createRequire(profile.installAnchor)('@deepseek-ai/dsh-llm') as Sdk
    const memory = new ProjectMemory(ctx, profile.dir, hostModel(ctx, sdk, config.record))
    memory.memoryInstalled = memory.botsInstalled = false
    // The skill reader also serves Bots with Memory unplugged. Other readers
    // require memory.scope(), which is unavailable until Memory is enabled.
    registerMemoryTools(memory, ctx)
    registerContext(ctx, memory, sdk, experiments)
    registerUI(ctx, memory)
    ctx.effect(() => () => memory.close())
    return shared = memory
  }
  return {
    get memoryInstalled() { return !!shared?.memoryInstalled },
    memory(child: Host) {
      const memory = acquire()
      memory.memoryInstalled = true
      child.effect(() => () => {
        memory.memoryInstalled = false
        return memory.pipeline.close()
      })
      registerLearnedSkills(child, memory)
      child.on('session/event', (session, event) => memory.capture(session, event))
      memory.pipeline.start()
    },
    bots(child: Host) {
      const memory = acquire()
      memory.botsInstalled = true
      const bot = registerCoBot(child, memory, experiments)
      memory.cobot = bot
      child.effect(() => () => {
        if (memory.cobot === bot) {
          memory.botsInstalled = false
          memory.cobot = undefined
        }
        return bot.close()
      })
      return bot
    },
  }
}
