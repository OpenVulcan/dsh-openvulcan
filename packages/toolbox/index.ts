import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-plan-mode'
import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/dsh-user-approval'
import { BUNDLED_SKILL_RANK, isSkillName, type SkillCandidate } from '@deepseek-ai/dsh-skill'
import { validateJsonSchemaValue, type JsonSchemaNode, type PreToolDecision,
  type ToolExecution, type ToolRunContext } from '@deepseek-ai/dsh-tools'

type Params = Record<string, unknown>
export interface Extension {
  name: string
  skill: { name: string; description: string; content: string }
  available(): Promise<boolean>
  help(params: Params): Promise<unknown>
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
    type: { type: 'string', enum: ['help', 'run'], description: 'Read usage information or request a single approved operation.' },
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
type Pending = { start: Session['seq']; reason: string; revision: number }

// An outer policy can replace ask with allow. Verify only this execution's new audit pair.
// 外层策略可能把询问改为放行，只接受本次执行新增且配对的审批记录。
async function approved(exec: ToolExecution, pending: Pending) {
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

export function installToolbox(ctx: Context, tools: Extension[]): () => void {
  const extensions = new Map(tools.map(tool => [tool.name, tool]))
  if (extensions.size !== tools.length || new Set(tools.map(tool => tool.skill.name)).size !== tools.length
    || tools.some(tool => !tool.name.trim() || !isSkillName(tool.skill.name))) {
    throw new Error('Invalid or duplicate OpenVulcan extension or skill name.')
  }
  let refresh: (() => void) | undefined
  let revision = 0
  const invalidate = () => { revision++; refresh?.() }
  ctx.inject(['tools', 'skills'], child => {
    const pending = new WeakMap<ToolExecution, Pending>()
    const started = new WeakMap<Session, Set<string>>()
    child.on('credentials/record-updated', invalidate)
    child.on('credentials/reference-updated', invalidate)
    child.on('settings/document-updated', invalidate)
    child.skills.registerProvider(control => {
      refresh = control.invalidate
      return {
        name: provider,
        async list({ signal }) {
          const candidates: SkillCandidate[] = []
          let complete = true
          for (const tool of extensions.values()) {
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
          return { candidates, complete }
        },
        async get(candidate, { signal }) {
          const tool = typeof candidate.locator === 'string' ? extensions.get(candidate.locator) : undefined
          if (!tool || tool.skill.name !== candidate.name || !await tool.available()) return undefined
          signal?.throwIfAborted()
          control.signal.throwIfAborted()
          return { ...tool.skill, invocation: candidate.invocation, source: candidate.source, provider }
        },
      }
    })
    child.on('tools/pre-execute', async (exec, next): Promise<PreToolDecision> => {
      if (exec.name !== name) return next()
      const downstream = await next()
      if (downstream.kind === 'deny' || downstream.kind === 'cancel') return downstream
      const input = parse(exec.arguments, extensions)
      if (input.type === 'help') return downstream
      if (!writable(child, exec) || !exec.agent) return { kind: 'deny', reason: 'A non-plan agent session is required.' }
      if (started.get(exec.agent.session)?.has(exec.callId)) return { kind: 'deny', reason: 'This operation already started.' }
      const version = revision
      if (!await input.tool.available() || version !== revision) return { kind: 'deny', reason: unavailable }
      if (exec.signal.aborted) return { kind: 'cancel' }
      const summary = input.tool.preview?.(input.params)
      const warning = ['Run ' + input.name + ' once. This may incur charges, upload input files and write output files.',
        summary].filter(Boolean).join('\n')
      const prior = downstream.kind === 'ask' ? downstream : undefined
      const message = [prior?.reason, warning].filter(Boolean).join('\n')
      // Distinguish concurrent requests even if the provider repeats a call id.
      // 即使供应商重复使用调用 ID，也能分辨并发请求的审批。
      const reason = message + '\nRequest ' + randomUUID()
      pending.set(exec, { start: exec.agent.session.seq, reason, revision })
      return { kind: 'ask', reason, displayReason: prior?.displayReason
        ? { ...Object.fromEntries(Object.entries(prior.displayReason).map(([locale, text]) => [locale, text + '\n' + warning])),
          en: prior.displayReason.en + '\n' + warning } : { en: message } }
    }, { prepend: true })
    child.tools.register({
      name, parameters,
      description: 'Call an available OpenVulcan extension by the name in its skill. Read help first. Each run requires approval and may incur charges. Never retry an uncertain paid operation automatically.',
      output: { schema: {}, render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }] },
      async execute(args, exec) {
        const input = parse(args, extensions)
        exec.signal.throwIfAborted()
        if (input.type === 'help') {
          if (!await input.tool.available()) throw new Error(unavailable)
          return input.tool.help(input.params)
        }
        const request = pending.get(exec)
        pending.delete(exec)
        if (!request || !exec.agent || exec.arguments !== args || !await approved(exec, request)) {
          throw new Error('Missing one-time approval for this operation.')
        }
        const checkApproval = () => {
          exec.signal.throwIfAborted()
          if (revision !== request.revision || !writable(child, exec)) {
            throw new Error('The extension or session changed during approval.')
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
  return invalidate
}
