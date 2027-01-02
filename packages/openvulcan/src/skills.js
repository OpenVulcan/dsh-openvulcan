import { callAllowed } from '../../toolbox/access.ts'
import { actionKey } from '../../collaboration/tool-access.ts'
import { promptLibrary } from '../../skills/prompts.mjs'
import { assistantGuides } from './assistant-guides.js'
import { randomUUID } from 'node:crypto'
import { watch } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { catalogSnapshot, dispatcherName, providerName, ManagedSkills, SkillRuntime,
  createSystemSkillStartup, SkillError } from 'vulcanskills/core'
import { discovery, validateOperation, describeActions } from '../../skills/dispatcher.mjs'
import { acceptWorkResult, attachOffice, callScript, hostRuntime } from '../../skills/host-runtime.mjs'
import { executeNative } from '../../skills/native-execution.mjs'

import { exposeFeature } from './feature.ts'
import { forwardImages, output, skillResults } from '../../skills/results.mjs'
import { manage, runtimeDownloads } from '../../skills/management.mjs'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl', 'skills', 'tools', 'workingDirectory', 'sandbox', 'sandboxPolicy', 'subprocess', 'profileContext']

// Use the tools package from the DSH installation that owns the running profile.
// 使用运行 profile 所属 DSH 安装中的工具包。
async function hostPipeline(installAnchor) {
  const installation = createRequire(installAnchor)
  const base = createRequire(installation.resolve('@deepseek-ai/dsh-base/package.json'))
  const entry = base.resolve('@deepseek-ai/dsh-tools/pipeline')
  const { ToolExecutionPipeline } = await import(pathToFileURL(entry).href)
  return ToolExecutionPipeline
}

// Adopt the restricted host's real process handle and wait for tree termination.
// 使用受限宿主的实际进程句柄，并等待进程树终止。
async function spawnConfined(ctx, policy, argv, options) {
  const command = policy.mode === 'danger-full-access' ? argv : (await ctx.sandbox.confine(argv, policy, options.signal)).argv
  options.signal.throwIfAborted()
  const env = Object.fromEntries(Object.keys(process.env).map(key => [key, undefined]))
  Object.assign(env, options.env)
  // The Windows ACL launcher can use the Desktop host executable as its Node interpreter.
  // Windows ACL 启动器可以使用桌面宿主的可执行文件作为 Node 解释器。
  if (process.versions.electron && command[0] === process.execPath) env.ELECTRON_RUN_AS_NODE = '1'
  const handle = ctx.subprocess.spawn({
    argv: command, cwd: options.cwd, env, graceMs: 1_000,
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' },
  })
  const done = handle.done.then(({ exitCode, signal }) => ({ code: exitCode, signal })).finally(() => handle.waitForExit())
  if (!handle.stdin || !handle.stdout || !handle.stderr) {
    handle.terminate()
    await done
    throw new SkillError('worker_unavailable', 'DSH did not connect every worker stream.')
  }
  return {
    stdin: handle.stdin, stdout: handle.stdout, stderr: handle.stderr,
    done,
    terminate: () => handle.terminate(),
  }
}

// Build a DSH definition for the exact tool name and contents that were advertised.
// 为已暴露的准确工具名称和内容构建 DSH 定义。
function definition(ctx, runtime, record, binding, mode, results) {
  return {
    name: binding.name, description: binding.tool.description, parameters: binding.input.value, output,
    async execute(args, exec) {
      if (!exec.agent) throw new SkillError('missing_session', 'VulcanSkills needs a calling session.')
      if (binding.tool.runtime === 'native') {
        const value = await runtime.store.nativeCall(record, binding, mode, args,
          pkg => executeNative(ctx, exec, pkg, binding.tool.id, args))
        return results.retain(value, exec, binding.name)
      }
      const session = exec.agent.session
      const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
      const policy = ctx.sandboxPolicy.resolve({ session, parent: exec.parent?.token })
      const value = await callScript(runtime, record, binding.tool.id, args, {
        ...hostRuntime(ctx, exec, cwd, undefined, blocks => forwardImages(args, blocks)),
        digest: record.digest, mode, cwd, signal: exec.signal,
        partition: JSON.stringify([session.header.id, policy]),
        spawnProcess: (argv, options) => spawnConfined(ctx, policy, argv, options),
      })
      const visible = acceptWorkResult(exec.agent, record, binding.tool.id, args, value)
      return results.retain(visible, exec, binding.name)
    },
  }
}

// Mount the common store and the native DSH agent/tool integration.
// 挂载共用技能仓库和 DSH 原生工具集成。
export function apply(ctx, config = {}) {
  exposeFeature(ctx)
  const store = new ManagedSkills(ctx.profileContext.startedBundles)
  // Only a separately mounted DSH bundle can compete with the embedded runtime.
  // 仅独立挂载的 DSH 插件会与内置运行时冲突，构建依赖不在启动清单内。
  const standalone = ctx.profileContext.startedBundles.find(name =>
    name === 'vulcanskills' || name === '@openvulcan/vulcanskills' || name === '@openvulcan/vulcan-skills')
  if (standalone) {
    manage(ctx, store, async () => [], standalone)
    return
  }
  const results = skillResults(ctx)
  ctx.tools.register(results.tool)
  const downloads = state => runtimeDownloads(ctx, state)
  const runtime = new SkillRuntime(store, { downloads })
  const startup = createSystemSkillStartup(store, config.systemSkills, error => {
    ctx.logger.warn(`VulcanSkills startup observer failed: ${String(error)}`)
  }, downloads)
  ctx.provide('vulcanSkillsStartup', startup)
  const active = new Map()
  let guides = new Map()
  let assignedGuides = []
  const prompts = promptLibrary(ctx, store, providerName)
  // Project metadata only. DSH still resolves each guide and authorizes every tool.
  // 只提供可选指引的元数据，正文解析与工具授权仍由 DSH 负责。
  ctx.provide('openvulcanAssistantSkills', {
    actions: () => closed ? [] : [...guides].flatMap(([skill, guide]) =>
      guide.candidate.invocation.modelInvocable ? [...guide.hidden].map(([action, target]) => ({
        id: actionKey(skill, action), name: action, skill, target: target.name,
      })) : []),
    list: () => closed ? [] : [...assignedGuides.map(item => ({ ...item })), ...prompts.guides()],
    body(id, version) {
      if (closed) return
      const row = assignedGuides.find(r => r.id === id && r.version === version && !r.direct)
      return row ? guides.get(row.name)?.content : prompts.body(id, version)
    },
  })
  let officialWork
  let refresh = Promise.resolve()
  let closed = false
  let watcher
  let timer
  let invalidate
  let pipeline
  let disposeDispatcher

  // Expose guides without starting runtime languages or installing dependencies.
  // 公布使用指引，不为列举动作启动解释器或安装依赖。
  const disposeGuides = ctx.skills.registerProvider(control => {
    invalidate = () => control.invalidate()
    return {
      name: providerName,
      async list() {
        await refresh
        return [...guides.values()].map(item => item.candidate)
      },
      async get(candidate) {
        const item = guides.get(candidate.name)
        if (!item || item.candidate.locator !== candidate.locator) return undefined
        const { rank: _rank, locator: _locator, ...summary } = item.candidate
        return { ...summary, content: item.content }
      },
    }
  })

  // Resolve the same scoped winners for discovery and execution, including legacy requests.
  // 查询和执行统一核对当前作用域的获选指引，旧调用也受相同限制。
  async function sessionActions(exec, args) {
    await refresh
    const snapshot = guides
    const session = exec.agent.session
    const host = ctx.workingDirectory.host(session)
    const hostIsOnlyMachine = host !== undefined && ctx.get('execHostPolicy')?.canSwitchHosts(session) === false
    const cwd = host?.cwd ?? await ctx.workingDirectory.ensure(exec.agent, exec.signal)
    const visible = await ctx.skills.list({ scope: exec.agent, cwd, host: host?.id, hostIsOnlyMachine, signal: exec.signal })
    const skills = []
    for (const item of visible) {
      const guide = snapshot.get(item.name)
      if (!guide?.hidden.size || guides.get(item.name) !== guide || !item.invocation.modelInvocable ||
          item.provider !== providerName || item.path !== guide.candidate.path || item.description !== guide.candidate.description ||
          (hostIsOnlyMachine && item.resourceBase?.host !== host.id)) continue
      const available = (id, tool) => callAllowed(ctx, exec.agent, actionKey(item.name, id)) && ctx.tools.getRegistration(tool.name, exec.agent) === undefined
      if (args.operation === 'list') {
        const actions = [...guide.hidden].filter(([id, tool]) => available(id, tool)).map(([id]) => id)
        if (actions.length) skills.push({ skill: item.name, description: guide.description, actions })
      } else if (args.skill === item.name || args.skill === guide.alias) {
        if (args.operation === 'describe') {
          const actions = new Map([...guide.hidden].filter(([id, tool]) => available(id, tool)))
          return describeActions(item.name, args, actions)
        }
        const target = guide.hidden.get(args.action)
        if (target && available(args.action, target)) return { skill: item.name, target }
      }
    }
    if (args.operation === 'list') return { skills }
    throw new SkillError('tool_not_found', 'Implicit action is not available in this session.')
  }

  // Repeat the normal DSH policy pipeline for the actual hidden action.
  // 对真正执行的隐式动作重新运行 DSH 常规策略链。
  const dispatcher = {
    name: dispatcherName,
    ...discovery,
    output,
    async execute(args, exec) {
      if (!exec.agent) throw new SkillError('missing_session', 'VulcanSkills needs a calling session.')
      const operation = validateOperation(args)
      const selection = await sessionActions(exec, args)
      if (operation !== 'call') return results.retain(selection, exec, dispatcherName)
      const { target } = selection
      const Pipeline = await (pipeline ??= hostPipeline(ctx.profileContext.installAnchor))
      const runner = new Pipeline(ctx, { get: candidate => candidate === target.name ? target : undefined })
      const prepare = await runner.prepare({
        callId: randomUUID(), rootCallId: exec.rootCallId, parent: { token: exec.token, host: exec.host }, agent: exec.agent,
        name: target.name, arguments: args.arguments, signal: exec.signal, toolStep: exec.toolStep,
      })
      const outcome = prepare.kind === 'dispatch' ? await runner.dispatch(prepare.exec) : prepare
      const result = await runner.complete(prepare.exec, outcome)
      for (const message of result.additionalContexts ?? []) exec.deferContext(message)
      if (result.isError) throw new SkillError(result.error?.code ?? 'skill_failed', result.error?.message ?? 'Implicit action failed.')
      if (result.concludesTurn) exec.concludeTurn()
      forwardImages(args, result.content)
      return result.value
    },
  }

  // Load a complete catalog revision and update only changed tool registrations.
  // 加载完整目录版本，只更新发生变化的工具注册。
  async function load() {
    const { rows, nextGuides, nextTools } = await catalogSnapshot(store, {
      guides,
      define: (record, binding, mode) => definition(ctx, runtime, record, binding, mode, results),
      occupied: name => !active.has(name) && ctx.tools.getRegistration(name) !== undefined,
    })
    if (closed) return
    for (const [toolName, old] of active) {
      if (nextTools.get(toolName)?.digest === old.digest) continue
      old.dispose()
      active.delete(toolName)
    }
    for (const [toolName, item] of nextTools) {
      if (!active.has(toolName)) active.set(toolName, { digest: item.digest, dispose: ctx.tools.register(item.tool) })
    }
    if ([...nextGuides.values()].some(guide => guide.hidden.size > 0)) {
      disposeDispatcher ??= ctx.tools.register(dispatcher)
    } else if (disposeDispatcher !== undefined) {
      disposeDispatcher()
      disposeDispatcher = undefined
    }
    prompts.sync(await store.state())
    assignedGuides = assistantGuides(rows, nextGuides, nextTools)
    officialWork = rows.some(row => row.id === 'openvulcan.work' && row.official && row.enabled && row.guide === 'vulcan-work')
      ? nextGuides.get('vulcan-work') : undefined
    if (guides.size !== nextGuides.size || [...nextGuides].some(([key, item]) => guides.get(key) !== item)) {
      guides = nextGuides
      invalidate?.()
    }
    return rows
  }

  // Serialize filesystem-triggered refreshes so an old read cannot publish last.
  // 串行处理文件变更触发的刷新，避免旧读取后发布。
  function schedule() {
    const task = refresh.then(load)
    refresh = task.catch(error => ctx.logger.warn('VulcanSkills catalog: ' + error.message))
    return task
  }
  attachOffice(ctx, () => officialWork, async exec => {
    const { skills } = await sessionActions(exec, { operation: 'list' })
    return skills.some(item => item.skill === 'vulcan-work')
  })
  manage(ctx, store, schedule, undefined, runtime, prompts)

  ctx.effect(() => {
    refresh = mkdir(store.home, { recursive: true }).then(() => {
      if (closed) return
      watcher = watch(store.home, (_event, file) => {
        if (file !== null && file !== 'skills.json') return
        clearTimeout(timer)
        timer = setTimeout(schedule, 75)
      })
      watcher.on('error', error => ctx.logger.warn(`VulcanSkills catalog watcher: ${error.message}`))
      return load()
    }).catch(error => ctx.logger.warn(`VulcanSkills catalog: ${error.message}`))
    void refresh.then(async () => {
      if (closed) return
      await startup.start()
      if (!closed && startup.getSnapshot().skills.length > 0) schedule()
    }).catch(error => ctx.logger.warn(`VulcanSkills startup: ${String(error)}`))
    return async () => {
      closed = true
      clearTimeout(timer)
      watcher?.close()
      disposeDispatcher?.()
      prompts.dispose?.()
      disposeGuides()
      for (const entry of active.values()) entry.dispose()
      active.clear()
      await Promise.all([startup.close(), runtime.close()])
    }
  }, 'vulcan-skills runtime')
}
