import { callAllowed } from './access.ts'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-plan-mode'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-user-approval'
import { BUNDLED_SKILL_RANK, isSkillName, type SkillCandidate, type SkillViewOptions } from '@deepseek-ai/dsh-skill'
import { validateJsonSchemaValue, type JsonSchemaNode, type PreToolDecision,
  type ToolExecution, type ToolRunContext } from '@deepseek-ai/dsh-tools'

type Params = Record<string, unknown>
export interface Extension {
  name: string
  configuration?: boolean
  actions?(): Promise<string[]>
  // A capability skill can dispatch to several executors. Only standalone tools own a static skill.
  // 一项能力可分发到多个执行器。仅独立工具在此声明静态技能。
  skill?: { name: string; description: string; content: string }
  available(): Promise<boolean>
  help(params: Params, policy: 'full-access' | 'approval-required' | 'unavailable', exec?: ToolRunContext): Promise<unknown>
  preview?(params: Params): string
  run(params: Params, exec: ToolRunContext, checkApproval: () => void): Promise<unknown>
}

const name = 'vulcan_tools_call'
const provider = 'openvulcan'
const unavailable = 'Extension unavailable. Check the installed OpenVulcan catalog and the provider credentials, then load the skill again.'
const parameters = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'Extension name published by an available OpenVulcan skill.' },
    type: { type: 'string', enum: ['help', 'run'], description: 'Read usage information or run one operation under the current session permissions.' },
    params: { type: 'object', additionalProperties: true, description: 'Extension arguments. Use {} for general help.' },
  },
  required: ['name', 'type', 'params'],
  additionalProperties: false,
} satisfies JsonSchemaNode

function parse(args: unknown, tools: Map<string, Extension>) {
  if (validateJsonSchemaValue(parameters, args).length) throw new Error('Expected exactly name, type (help or run), and an object params.')
  const input = args as { name: string; type: 'help' | 'run'; params: Params }
  const tool = tools.get(input.name)
  if (!tool) throw new Error('Unknown OpenVulcan extension.')
  return { ...input, tool }
}

type Session = NonNullable<ToolExecution['agent']>['session']
type Prompt = { start: Session['seq']; reason: string }
type Pending = { revision: number; prompt?: Prompt }

// Auto review and delegated sessions may share individual knobs with Full access.
// 自动审查或派生会话可能复用部分权限设置，需同时核对预设和本次调用的实际权限。
function fullAccess(ctx: Context, exec: ToolExecution) {
  if (!exec.agent) return false
  const { session, ctx: scope } = exec.agent
  const presets = scope?.get('permissionPresets') ?? ctx.get('permissionPresets')
  const preset = presets?.current(session)
  if (!presets || preset !== 'danger-full-access' || presets.resolve(preset).approval !== 'never') return false
  const sandbox = scope?.get('sandboxPolicy') ?? ctx.get('sandboxPolicy')
  const request = { session, parent: exec.parent?.token }
  return sandbox?.resolve(request).mode === 'danger-full-access'
}

// An outer policy can replace ask with allow. Verify only this execution's new audit pair.
// 外层策略可能把询问改为放行，只接受本次执行新增且配对的审批记录。
async function approved(exec: ToolExecution, pending: Prompt) {
  if (!exec.agent) return false
  const events = await exec.agent.session.readEvents(pending.start)
  let id: string | undefined
  for (const event of events) {
    if (event.type === 'approval/asked' && event.data.toolName === name && event.data.callId === exec.callId
      && event.data.reason === pending.reason) id = event.data.id
    if (event.type === 'approval/decided' && id !== undefined && event.data.id === id) {
      return event.data.outcome === 'allowed-once'
    }
  }
  return false
}

function writable(ctx: Context, exec: ToolExecution) {
  if (!exec.agent) return false
  // The standard Web profile disables the optional plan-mode plugin; a child agent can still own one.
  // 标准 Web 配置默认关闭计划模式插件，子代理仍可能单独启用。
  const controller = exec.agent.ctx?.get('planMode') ?? ctx.get('planMode')
  if (!controller) return true
  const state = controller.get(exec.agent)
  return state.active === false && state.pending !== true
}

declare module '@deepseek-ai/cordis' {
  interface Context { openvulcanToolbox: ReturnType<typeof installToolbox> }
}

// One dispatcher per package. Features contribute skills only for their own lifetime.
// 共用一个调用入口。各子插件独立注册和撤下技能，不依赖模型管理是否开启。
export function installToolbox(ctx: Context) {
  const extensions = new Map<string, Extension>()
  let mounted: { dispose(): unknown } | undefined
  let refresh: (() => void) | undefined
  let revision = 0
  const invalidate = () => { revision++; refresh?.() }
  const mount = () => ctx.inject(['tools', 'skills'], child => {
    const pending = new WeakMap<ToolExecution, Pending>()
    const started = new WeakMap<Session, Set<string>>()
    child.on('credentials/record-updated', invalidate)
    child.on('credentials/reference-updated', invalidate)
    child.on('settings/document-updated', invalidate)
    child.skills.registerProvider(control => {
      refresh = control.invalidate
      return {
        name: provider,
        async list({ signal, scope }: SkillViewOptions) {
          const candidates: SkillCandidate[] = []
          const version = revision
          let complete = true
          for (const tool of extensions.values()) {
            if (!tool.skill || !callAllowed(child, scope, tool.name)) continue
            signal?.throwIfAborted()
            control.signal.throwIfAborted()
            try {
              if (!await tool.available()) continue
            } catch { complete = false; continue }
            candidates.push({
              name: tool.skill.name, description: tool.skill.description, provider, source: 'bundled',
              rank: BUNDLED_SKILL_RANK, locator: tool.name, invocation: { modelInvocable: true, userInvocable: true },
            })
          }
          signal?.throwIfAborted()
          control.signal.throwIfAborted()
          if (version !== revision) return { candidates: [], complete: false }
          return { candidates: candidates.filter(item => callAllowed(child, scope, String(item.locator))), complete }
        },
        async get(candidate, { signal, scope }: SkillViewOptions) {
          const version = revision
          const tool = typeof candidate.locator === 'string' ? extensions.get(candidate.locator) : undefined
          if (!tool?.skill || !callAllowed(child, scope, tool.name) || tool.skill.name !== candidate.name || !await tool.available()) return undefined
          signal?.throwIfAborted()
          control.signal.throwIfAborted()
          if (version !== revision || !callAllowed(child, scope, tool.name)) return undefined
          return { ...tool.skill, invocation: candidate.invocation, source: candidate.source, provider }
        },
      }
    })
    child.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
      if (exec.name !== name) return next()
      const downstream = await next()
      if (downstream.kind === 'deny' || downstream.kind === 'cancel') return downstream
      const input = parse(exec.arguments, extensions)
      if (!callAllowed(child, exec.agent, input.name)) return { kind: 'deny', reason: unavailable }
      if (input.type === 'help') return downstream
      if (!writable(child, exec) || !exec.agent) return { kind: 'deny', reason: 'A non-plan agent session is required.' }
      if (started.get(exec.agent.session)?.has(exec.callId)) return { kind: 'deny', reason: 'This operation already started.' }
      const version = revision
      if (!await input.tool.available() || version !== revision) return { kind: 'deny', reason: unavailable }
      if (exec.signal.aborted) return { kind: 'cancel' }
      const summary = input.tool.preview?.(input.params)
      if (downstream.kind === 'allow' && fullAccess(child, exec)) {
        pending.set(exec, { revision: version })
        return downstream
      }
      const warning = input.tool.configuration ? summary! : ['Run ' + input.name + ' once. This may incur charges, upload input files and write output files.',
        summary].filter(Boolean).join('\n')
      const prior = downstream.kind === 'ask' ? downstream : undefined
      const message = [prior?.reason, warning].filter(Boolean).join('\n')
      // Distinguish concurrent requests even if the provider repeats a call id.
      // 即使供应商重复使用调用 ID，也能分辨并发请求的审批。
      const reason = message + '\nRequest ' + randomUUID()
      pending.set(exec, { revision: version, prompt: { start: exec.agent.session.seq, reason } })
      return { kind: 'ask', reason, displayReason: prior?.displayReason
        ? { ...Object.fromEntries(Object.entries(prior.displayReason).map(([locale, text]) => [locale, text + '\n' + warning])),
          en: prior.displayReason.en + '\n' + warning } : { en: message } }
    }, { prepend: true })
    child.tools.register({
      name, parameters,
      description: 'Call an available OpenVulcan extension by the name in its skill. Read help first. Runs may incur charges. Full access runs directly. Invoke the tool normally and let Harness handle any required confirmation. Never retry an uncertain paid operation automatically.',
      output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec) {
        const input = parse(args, extensions)
        if (!callAllowed(child, exec.agent, input.name)) throw new Error(unavailable)
        exec.signal.throwIfAborted()
        if (input.type === 'help') {
          const version = revision
          if (!await input.tool.available() || version !== revision || !callAllowed(child, exec.agent, input.name)) throw new Error(unavailable)
          exec.signal.throwIfAborted()
          const policy = !writable(child, exec) ? 'unavailable' : fullAccess(child, exec) ? 'full-access' : 'approval-required'
          return input.tool.help(input.params, policy, exec)
        }
        const request = pending.get(exec)
        pending.delete(exec)
        if (!request || !exec.agent || exec.arguments !== args) throw new Error('Missing tool execution permission.')
        if (request.prompt && !await approved(exec, request.prompt)) throw new Error('Missing one-time approval for this operation.')
        const checkApproval = () => {
          exec.signal.throwIfAborted()
          if (!callAllowed(child, exec.agent, input.name) || revision !== request.revision || !writable(child, exec) || (!request.prompt && !fullAccess(child, exec))) {
            throw new Error('The extension or session permissions changed before dispatch.')
          }
        }
        if (!await input.tool.available()) throw new Error(unavailable)
        checkApproval()
        const session = exec.agent.session
        const calls = started.get(session) ?? new Set<string>()
        if (calls.has(exec.callId)) throw new Error('This operation already started.')
        calls.add(exec.callId)
        started.set(session, calls)
        return input.tool.run(input.params, exec, checkApproval)
      },
    })
  })
  function register(owner: Context, tools: Extension[]) {
    owner.effect(() => {
      const all = [...extensions.values(), ...tools]
      const skills = all.flatMap(t => t.skill ? [t.skill.name] : [])
      if (!tools.length || all.some(t => !t.name.trim()) || skills.some(id => !isSkillName(id))
        || new Set(all.map(t => t.name)).size !== all.length || new Set(skills).size !== skills.length) {
        throw new Error('Invalid or duplicate OpenVulcan extension or skill name.')
      }
      for (const tool of tools) extensions.set(tool.name, tool)
      mounted ??= mount()
      invalidate()
      return () => {
        for (const tool of tools) extensions.delete(tool.name)
        invalidate()
        if (!extensions.size) {
          refresh = undefined
          const previous = mounted
          mounted = undefined
          void previous?.dispose()
        }
      }
    })
  }
  async function catalog() {
    const tools = [...extensions.values()]
    const rows = await Promise.all(tools.map(async tool => {
      try {
        const actions = await tool.actions?.()
        if (actions) return [...new Set(actions)].map(action => ({id: tool.name + '/' + action, name: tool.name}))
        return await tool.available() ? [{id: tool.name, name: tool.name}] : []
      } catch { return [] }
    }))
    return rows.flatMap((items, i) => extensions.get(tools[i]!.name) === tools[i] ? items : [])
  }
  return { register, invalidate, catalog, has: (name: string) => extensions.has(name) }
}
