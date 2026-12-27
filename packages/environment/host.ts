import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-plan-mode'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-shell-env'
import type {} from '@deepseek-ai/dsh-workspace'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { validateJsonSchemaValue, type JsonSchemaNode, type ToolExecution } from '@deepseek-ai/dsh-tools'
import type { Extension } from '../toolbox/index.ts'
import { endpoint, alias, type Directory } from './contracts.ts'
import { applicable, change, check, effective, EnvironmentStore, metadata, object, setSession, storeKey, targetOf,
  type Location, type Row } from './store.ts'
import { guardStreams, localOutput } from './streams.ts'
import { Prompts } from './prompts.ts'

const parameters = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['set_session', 'request'] },
    name: { type: 'string', description: 'Variable name for set_session.' },
    value: { type: 'string', description: 'Public session value only. Omit to remove. Never provide credentials.' },
    description: { type: 'string' },
    reason: { type: 'string', description: 'Why the user needs to provide the requested credentials.' },
    variables: { type: 'array', items: {
      type: 'object', properties: { name: { type: 'string' }, description: { type: 'string' } },
      required: ['name'], additionalProperties: false,
    } },
  },
  required: ['action'], additionalProperties: false,
} satisfies JsonSchemaNode

function location(ctx: Context, { agent }: ToolExecution): Location {
  check(agent)
  const root = agent.session.header.origin === 'subagent' ? ctx.subagents.rootOf(agent) : agent
  const session = root.session.header.id
  return { session, workspace: ctx.workspaceRegistry.resolveBySession(session)?.id }
}

function writable(ctx: Context, { agent }: ToolExecution) {
  if (!agent) return false
  const plan = agent.ctx.get('planMode') ?? ctx.get('planMode')
  if (!plan) return true
  const state = plan.get(agent)
  return state.active === false && !state.pending
}

export function shellValues(rows: Row[], at: Location) {
  return Object.fromEntries(effective(rows, at).filter(r => !r.secret).map(r => [alias(r.name), r.value]))
}

// Resolve once for the new process. An unchecked override must also suppress
// an injection authorized at a lower priority.
// 按有效范围生成子进程快照。高优先级变量未勾选时也要遮蔽低优先级的注入授权。
export function processValues(rows: Row[], at: Location) {
  return Object.fromEntries(effective(rows, at).filter(r => r.inject).map(r => [r.name, r.value]))
}

export function installEnvironment(ctx: Context, output = localOutput) {
  const prompts = new Prompts()
  const store = new EnvironmentStore(ctx.credentials, () => refreshShell?.())
  let refreshShell: (() => void) | undefined
  const load = () => void store.read().catch(() => ctx.logger.warn('Environment records unavailable.'))
  ctx.effect(() => () => { prompts.close(); return store.dispose() })
  ctx.on('credentials/record-updated', key => { if (key === storeKey) load() })
  ctx.on('workspace/session-deleted', async ({ sessionIds }) => {
    const deleted = new Set<string>(sessionIds)
    const keep = (r: Row) => r.scope !== 'session' || !deleted.has(r.target)
    if ((await store.read()).rows.some(r => !keep(r))) {
      await store.update(undefined, rows => { rows.splice(0, rows.length, ...rows.filter(keep)) })
    }
  })
  ctx.inject(['shellEnv'], shell => {
    let unregister: (() => void) | undefined
    let registered = ''
    function refresh() {
      const names = [...new Set(store.rows.filter(r => !r.secret).map(r => alias(r.name)))].sort()
      if (names.join(',') === registered) return
      unregister?.()
      registered = ''
      if (!names.length) return
      unregister = shell.shellEnv.register({
        name: 'openvulcan-environment',
        variables: Object.fromEntries(names.map(key => [key, { description: 'User-defined OpenVulcan variable.' }])),
        resolve(exec) {
          if (!exec.agent || exec.host) return {}
          return shellValues(store.rows, location(ctx, exec))
        },
      })
      registered = names.join(',')
    }
    refreshShell = refresh
    refresh()
    shell.effect(() => () => { refreshShell = undefined; unregister?.() })
  })
  load()

  let streaming = false
  const protection = () => ({
    streaming,
    spill: ['stdout', 'stderr'].map(label => join(tmpdir(), 'dsh-subprocess-*', 'dsh-subprocess-*-' + label + '.log')),
  })
  ctx.inject(['subprocess', 'tools'], async child => {
    try {
      const api = await output()
      child.effect(function* () {
        const guard = guardStreams(child.subprocess, api)
        streaming = true
        yield () => { guard.close(); streaming = false }
        yield child.on('tools/execute', async (exec, next) => {
          if (!exec.agent || exec.host || !['bash', 'pwsh', 'terminal_open'].includes(exec.name)) return next()
          const at = location(ctx, exec)
          // Include shadowed secrets: a process can print a value from any applicable layer.
          // 进程可能输出被同名变量遮蔽的密钥，三个适用层都要参与脱敏。
          const { rows } = await store.read()
          const secrets = rows.filter(row => row.secret && applicable(row, at)).map(row => row.value)
          return guard.run(exec.agent.session.header.id, secrets, next, processValues(rows, at))
        })
      })
    } catch {
      child.logger.warn('Local output stream protection unavailable. Original-name injection disabled.')
    }
  })

  const environment: Extension = {
    name: 'env',
    configuration: true,
    skill: {
      name: 'openvulcan-environment',
      description: 'When a local command needs a variable, token or API key, check DSH variables first and open the secure entry dialog for missing credentials.',
      content: [
        'Call vulcan_tools_call with {"name":"env","type":"help","params":{}} to list effective variables. Use injectedAs or the public shell alias by reference. Never inspect or print secrets.',
        'If missing, proactively open the dialog via {"name":"env","type":"run","params":{"action":"request","reason":"Why needed","variables":[{"name":"SERVICE_TOKEN"}]}}. Never ask for values in chat. Respect refusal. After saving recheck help, since only the user can enable injection.',
        'Session overrides workspace, then global. Injection only affects DSH local commands and newly opened tool terminals. System and user environments stay unchanged.',
      ].join('\n'),
    },
    available: async () => true,
    async help(params, policy, exec) {
      check(exec?.agent && !Object.keys(params).length)
      const at = location(ctx, exec)
      const variables = effective((await store.read()).rows, at).map(r => {
        const { name, scope, description, secret, shell, value } = metadata(r)
        return { name, scope, description, secret, ...(secret ? {} : { shell, value }),
          ...(streaming && r.inject ? { injectedAs: name } : {}) }
      })
      return { variables, policy, run: parameters }
    },
    preview(args) {
      check(!validateJsonSchemaValue(parameters, args).length)
      return args.action === 'request' ? 'Open the DSH credential entry dialog.' : 'Change a public session variable.'
    },
    async run(args, exec, checkApproval) {
      check(!validateJsonSchemaValue(parameters, args).length && exec.agent)
      const at = location(ctx, exec)
      const allowed = () => !exec.signal.aborted && writable(ctx, exec)
        && location(ctx, exec).workspace === at.workspace
      checkApproval()
      check(allowed())
      if (args.action === 'set_session') {
        check(!('variables' in args) && !('reason' in args))
        await store.update(undefined, rows => { checkApproval(); check(allowed()); setSession(rows, at, args) })
        return { action: args.action, name: args.name, removed: args.value === undefined }
      }
      check(args.action === 'request' && !('value' in args || 'name' in args || 'description' in args)
        && exec.agent.session.header.origin !== 'subagent')
      return { status: await prompts.request(at, args, exec.signal, allowed) }
    },
  }
  ctx.openvulcanToolbox.register(ctx, [environment])

  ctx.inject(['connection'], host => {
    async function handle(input: unknown) {
      check(object(input))
      if (input.action === 'pending') {
        check(typeof input.session === 'string' && input.session.length > 0)
        const pending = prompts.poll(input.session)
        return pending && { ...pending, protection: protection() }
      }
      if (input.action === 'submit' || input.action === 'decline') {
        await prompts.answer(store, input)
        return true
      }
      const registry = host.workspaceRegistry
      if (input.action !== 'list') {
        const { revision, action } = input
        check(typeof revision === 'string' && (action === 'create' || action === 'save' || action === 'delete'))
        const target = targetOf(input)
        await store.update(revision, rows => {
          if (action !== 'delete' && target.scope !== 'global') {
            check(target.scope === 'workspace' ? registry.list().some(w => w.id === target.target)
              : registry.resolveBySession(target.target as SessionId))
          }
          change(rows, target, input, action)
        })
      }
      const { revision, rows } = await store.read()
      return { revision, protection: protection(), variables: rows.map(metadata),
        workspaces: registry.list().map(w => ({ id: w.id, title: w.title, sessions: [...w.sessionIds] })) } satisfies Directory
    }
    host.effect(() => host.connection.fetch.register({
      path: endpoint, methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
        const headers = { 'Cache-Control': 'no-store' }
        try { return Response.json(await handle(await request.json()), { headers }) }
        catch { return new Response(null, { status: 409, headers }) }
      },
    }))
  })
}
