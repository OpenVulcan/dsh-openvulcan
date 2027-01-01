import { modelErrorCode } from './model-errors.ts'
import { redact } from './redact.ts'
import { createRequire } from 'node:module'
import { human } from './conversation-search.ts'
import { allowedModel, memberDefault, dispatchPolicy } from './cobot-dispatch-policy.ts'
import { listModels, resolveExecution, selectExecution } from './cobot-execution.ts'
import { check, field } from './cobot-ledger.ts'
import { crewUsageRun, type CrewBot } from './cobot-crew-store.ts'
import type { Live } from './cobot-projects.ts'
import { workspaceRegistry, type HostEvent, type Message, type Session } from './host.ts'
import { parseModelObject } from './model.ts'
import { watchGuide, watchResume } from './bot-prompts.ts'
import { privateSessionEvent, workspaceSessions } from './workspace-sessions.ts'
import type { ProjectMemory } from './service.ts'

type Space = { id: string; path: string; title: string }
type Row = { sessionId: string; seq: number; status: 'running' | 'error' | 'completed' | 'stopped'
  updatedAt: number; model?: string; problem?: string; maintenance?: 'checking' | 'wait' | 'follow' | 'switch' | 'failed' }
type Watch = { room: string; workspace: string; path: string; auto: boolean; rows: Row[]; excluded: string[] }
const key = 'ovbotSessionWatches'
const source = 'openvulcan-watch'
const timeout = 90_000

export function sessionWatches(memory: ProjectMemory, open: () => boolean, botFor: (room: string) => CrewBot | undefined,
  spaces: (bot: CrewBot) => Space[], makeMessage = (): Message => {
    const sdk = createRequire(memory.ctx.get('profileContext').installAnchor)('@deepseek-ai/dsh-llm')
    return sdk.createUserMessage({ source: { kind: source }, content: [{ type: 'text', text: watchResume }] })
  }) {
  const { ctx, state } = memory
  const pending = new Map<string, { abort: AbortController; entry: Watch; seq: number }>()
  const load = () => state.get<Watch[]>(key, [])
  const grants = (room: string) => {
    const bot = botFor(room)
    return bot ? spaces(bot) : []
  }
  const allowed = (w: Watch) => grants(w.room).some(g => g.id === w.workspace && g.path === w.path)
  function visible(w: Watch, id: string) {
    const registry = workspaceRegistry(ctx)
    const space = registry.get(w.workspace)
    if (space?.path !== w.path || !space.sessionIds.includes(id) || registry.archivedSessionIds?.includes(id) ||
      !memory.permits(id) || memory.cobot?.isCoBot(id) || memory.cobot?.taskId(id) || memory.cobot?.crewUsage(id) ||
      state.get('assistantPrivate:' + id, false)) return false
    if (state.db.prepare('SELECT 1 FROM ovbot_crew_sessions WHERE id=?').get(id)) return false
    const agent = ctx.agents.get(id)
    if (agent && (ctx.workingDirectory.get(agent.session) !== w.path || memory.foreignTurn.has(agent))) return false
    const scope = memory.projects.boundId(w.path)
    return !['global', ...(scope ? [scope] : [])].some(k =>
      memory.files.pending(k) || memory.ranges(k).some(r => r.sessionId === id))
  }
  function save(all: Watch[]) {
    state.set(key, all.length ? all : undefined)
    for (const [id, job] of pending) {
      if (!all.some(w => w.auto && w.room === job.entry.room && w.workspace === job.entry.workspace &&
        w.path === job.entry.path && w.rows.some(r => r.sessionId === id && r.seq === job.seq))) job.abort.abort()
    }
  }
  function forget(ids: readonly string[]) {
    const gone = new Set(ids)
    for (const id of gone) pending.get(id)?.abort.abort()
    if (!gone.size || !memory.writable()) return
    state.write(() => {
      const all = load()
      let changed = false
      for (const w of all) {
        const rows = w.rows.filter(r => !gone.has(r.sessionId))
        const excluded = w.excluded.filter(id => !gone.has(id))
        if (rows.length === w.rows.length && excluded.length === w.excluded.length) continue
        w.rows = rows
        w.excluded = excluded
        changed = true
      }
      if (changed) save(all)
    })
  }
  function prune(removed?: string) {
    if (!open() && !removed) return
    state.write(() => {
      const all = load()
      const live = all.filter(w => w.room !== removed && (!open() || allowed(w)))
      if (live.length !== all.length) save(live)
    })
  }
  function configure(args: Record<string, unknown>) {
    const room = field(args.room)
    check(open() && botFor(room), 'unavailable')
    if (args.action !== 'watch') state.write(() => {
      check(memory.writable(), 'read_only')
      const space = grants(room).find(g => g.id === args.workspace)
      check(space && space.path === args.path, 'workspace_unavailable')
      const all = load().filter(allowed)
      const w = all.find(x => x.room === room && x.workspace === space.id)
      if (args.action === 'watchProject') {
        check(typeof args.enabled === 'boolean', 'invalid_input')
        if (!w && args.enabled) all.push({ room, workspace: space.id, path: space.path, auto: false, rows: [], excluded: [] })
        if (w && !args.enabled) all.splice(all.indexOf(w), 1)
      } else if (args.action === 'watchAuto') {
        check(w && typeof args.enabled === 'boolean', 'invalid_input')
        check(!args.enabled || !all.some(x => x !== w && x.path === space.path && x.auto), 'conflict')
        w.auto = args.enabled
        if (!w.auto) for (const row of w.rows) if (row.maintenance === 'checking') delete row.maintenance
      } else {
        const id = field(args.sessionId)
        check(args.action === 'unwatchSession' && w && w.rows.some(r => r.sessionId === id), 'invalid_input')
        w.rows = w.rows.filter(r => r.sessionId !== id)
        w.excluded.push(id)
      }
      save(all)
    })
    const all = load()
    return { projects: grants(room).map(g => {
      const w = all.find(x => x.room === room && x.workspace === g.id && x.path === g.path)
      const rows = w?.rows.filter(r => visible(w, r.sessionId)).map(r => {
        const agent = ctx.agents.get(r.sessionId)
        const title = agent && ctx.get('sessionTitle')?.get(agent.session)?.title
        return { ...r, ...(title && {title: redact(title).slice(0, 160)}),
          ...(r.maintenance === 'checking' && !pending.has(r.sessionId) && {maintenance:'failed'}) }
      }) ?? []
      return { ...g, enabled: !!w, auto: !!w?.auto, occupied: all.some(x => x.auto && x.path === g.path && x.room !== room && allowed(x)), rows }
    }) }
  }
  async function maintain(entry: Watch, session: Session, row: Row) {
    const id = session.id
    const job = { entry, seq: row.seq, abort: new AbortController() }
    pending.set(id, job)
    const signal = AbortSignal.any([job.abort.signal, AbortSignal.timeout(timeout)])
    const current = () => load().find(w => w.auto && w.room === entry.room && w.workspace === entry.workspace &&
      w.path === entry.path && w.rows.some(r => r.sessionId === id && r.seq === row.seq))
    const live = ctx.agents.get(id) as Live | undefined
    const finish = (action: Row['maintenance'], model?: string) => state.write(() => {
      const all = load()
      const target = all.find(w => w.room === entry.room && w.workspace === entry.workspace && w.path === entry.path && w.auto)
        ?.rows.find(r => r.sessionId === id && r.seq === row.seq)
      if (target) {
        target.maintenance = action
        if (model) target.model = model
        state.set(key, all)
      }
    })
    try {
      check(live && live.session === session && live.model, 'session_unavailable')
      if (live.status !== 'idle' && live.whenIdle) {
        await Promise.race([live.whenIdle(), new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }))])
      }
      const previous = live.model.current()
      const seq = session.seq
      const room = entry.room
      const reviewer = () => room === 'cobot' ? memory.route('cobot') : botFor(room)?.model ?? memberDefault(state, memory.route('default'), memory.route('cobot'))
      const route = reviewer()
      const policy = dispatchPolicy(state, room)
      const validate = () => {
        signal.throwIfAborted()
        check(open() && memory.writable(session) && current() && allowed(entry) && visible(entry, id) &&
          ctx.agents.get(id) === live && live.session === session && session.seq === seq &&
          live.status === 'idle' && live.inbox && !live.inbox.nextStep.length && !live.inbox.nextTurn.length &&
          !ctx.get('goals')?.get(live) && JSON.stringify(previous) === JSON.stringify(live.model?.current()) &&
          (room === 'cobot' || !!route && allowedModel(dispatchPolicy(state, 'cobot'), route)) && JSON.stringify(reviewer()) === JSON.stringify(route) && JSON.stringify(dispatchPolicy(state, room)) === JSON.stringify(policy),
        'revoked')
      }
      validate()
      check(route && previous && (room === 'cobot' || allowedModel(dispatchPolicy(state, 'cobot'), route)), 'model_unavailable')
      const log = session.snapshotEvents(session.inheritedEventCount)
      check(log.findLast(e => e.type === 'turn/end' || e.type === 'turn/start' || human(e))?.seq === row.seq, 'revoked')
      const start = log.findLast(e => e.type === 'turn/start')?.seq
      const evidence = await workspaceSessions(memory, { workspaces: () => grants(room), selected: entry.workspace, track() {} },
        { action: 'read', sessionId: id }, () => { validate(); return true }, signal)
      const messages = evidence.messages?.filter(m => start !== undefined && m.seq > start)
      check(messages?.some(m => m.role === 'user'), 'session_unavailable')
      const models = row.status === 'error' ? (await listModels(ctx)).filter(m => allowedModel(policy, m) &&
        (m.provider !== previous.provider || m.model !== previous.model)).map(({ provider, model }) => ({ provider, model })) : []
      validate()
      const result = await memory.model({ kind: 'chat', route, signal, check: validate, system: watchGuide,
        usageOrigin: { bot: room, room, run: crewUsageRun(room, 'watch:' + id + ':' + row.seq), purpose: 'followup' },
        input: { status: row.status, problem: row.problem, current: previous, models, preference: policy?.preference, messages } })
      validate()
      const plan = parseModelObject(String(result.text))
      if (plan.action === 'wait') return finish('wait')
      const candidate = models.find(m => m.provider === plan.provider && m.model === plan.model)
      check(plan.action === 'switch' ? !!candidate : plan.action === 'follow' && allowedModel(policy, previous), 'model_unavailable')
      const target = await resolveExecution(ctx, plan.action === 'switch' ? candidate! : previous, signal)
      check(target && allowedModel(policy, target), 'model_unavailable')
      const message = makeMessage()
      validate()
      // No generated instructions enter the user's session. Only a fixed continuation, once per human turn.
      // 仅发送固定续接指令，每轮用户操作最多一次，避免监听反馈形成循环。
      try {
        if (plan.action === 'switch') selectExecution(live, target)
        live.followup(message)
      } catch (error) {
        if (plan.action === 'switch' && live.status === 'idle') selectExecution(live, previous)
        throw error
      }
      finish(plan.action, target.model)
    } catch {
      if (!job.abort.signal.aborted) finish('failed')
    } finally {
      if (pending.get(id) === job) pending.delete(id)
    }
  }
  function event(session: Session, ev: HostEvent) {
    if (ev.type !== 'turn/end' && ev.type !== 'user/message' && ev.type !== 'turn/start') return
    if (ev.type === 'turn/start' || human(ev)) pending.get(session.id)?.abort.abort()
    if (!open() || !memory.permits(session.id) || session.header.parentSession || session.header.origin === 'subagent' ||
      ev.type === 'turn/start' || !load().some(w => w.path === session.header.cwd)) return
    const events = session.snapshotEvents(session.inheritedEventCount)
    const start = events.findLastIndex(e => e.type === 'turn/start')
    if (start < 0 || events.some(privateSessionEvent)) return
    const turn = events.slice(start)
    const own = turn.some(e => e.type === 'user/message' && e.data.source?.kind === source)
    if ((!own && !turn.some(human)) || turn.some(e => e.type === 'user/message' &&
      (e.data.source?.principal !== undefined || ['goal','schedule'].includes(e.data.source?.kind ?? '')))) return
    const kind = ev.data.reason?.kind === 'failure' ? 'error' : ev.data.reason?.kind
    const status = ev.type !== 'turn/end' ? 'running' : kind === 'completed' || kind === 'error' ? kind : 'stopped'
    const action = state.write(() => {
      const all = load()
      let changed = false
      let next: { w: Watch; row: Row } | undefined
      for (const w of all) {
        const sessionId = session.id
        if (w.path !== session.header.cwd || !allowed(w) || w.excluded.includes(sessionId) || !visible(w, sessionId)) continue
        const previous = w.rows.find(r => r.sessionId === sessionId)
        if (previous && previous.seq >= ev.seq) continue
        const row: Row = { sessionId, seq: ev.seq, status, updatedAt: Date.now(), model: ctx.agents.get(sessionId)?.model?.current()?.model,
          ...(status === 'error' && { problem: modelErrorCode(ev.data.reason?.failure ?? ev.data.reason?.error) }),
          ...(own && { maintenance: previous?.maintenance }) }
        if (!own && w.auto && memory.writable(session) && (status === 'completed' || status === 'error')) {
          row.maintenance = 'checking'
          next = { w, row }
        }
        w.rows = [row, ...w.rows.filter(r => r.sessionId !== sessionId)]
        changed = true
      }
      if (changed) save(all)
      return next
    })
    if (action) void maintain(action.w, session, action.row).catch(e => memory.warn(e, 'sessions', 'archive'))
  }
  return { configure, event, prune, forget, stop() { for (const job of pending.values()) job.abort.abort() } }
}
