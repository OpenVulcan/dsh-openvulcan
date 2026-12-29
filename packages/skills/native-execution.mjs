import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

import { invokeNative } from 'vulcanskills/core'

export function executeNative(ctx, exec, pkg, action, args) {
  if (!exec.agent) throw new Error('Native skill requires a session.')
  return invokeNative({
    signal: exec.signal,
    async prepare(signal) {
      const cwd = await ctx.workingDirectory.ensure(exec.agent, signal)
      const policy = ctx.sandboxPolicy.resolve({ session: exec.agent.session, parent: exec.parent?.token })
      const confine = async argv => policy.mode === 'danger-full-access' ? argv : (await ctx.sandbox.confine(argv, policy, signal)).argv
      return { cwd, confine, spawn: options => ctx.subprocess.spawn(options) }
    },
    patchTools: () => sessionTools(ctx, exec),
  }, pkg, action, args)
}

// Nested filesystem operations must reach the host policy, approval and observation hooks.
// 嵌套文件操作同样经过宿主策略、审批与文件版本检查。
export async function sessionTools(ctx, exec) {
  const install = createRequire(ctx.profileContext.installAnchor)
  const base = createRequire(install.resolve('@deepseek-ai/dsh-base/package.json'))
  const { ToolExecutionPipeline } = await import(pathToFileURL(base.resolve('@deepseek-ai/dsh-tools/pipeline')).href)
  const pipeline = new ToolExecutionPipeline(ctx, {
    get(name, scope, step) {
      const entry = ctx.tools.get(name, scope)
      if (entry) return !step || step.declares(entry) ? entry : undefined
      const program = exec.parent && ctx.tools.get('run_code', scope)
      if (program && (!step || step.declares(program))) return ctx.tools.getRegistration(name, scope)
    },
  })
  async function call(name, parameters, signal = exec.signal, onContent) {
    const prepared = await pipeline.prepare({
      callId: randomUUID(), rootCallId: exec.rootCallId, parent: { token: exec.token, host: exec.host },
      agent: exec.agent, toolStep: exec.toolStep, signal, name, arguments: parameters,
    })
    const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
    const result = await pipeline.complete(prepared.exec, outcome)
    for (const message of result.additionalContexts ?? []) exec.deferContext(message)
    if (result.isError) throw new Error(result.error.message)
    if (result.concludesTurn) exec.concludeTurn()
    onContent?.(result.content)
    return result.value
  }
  return call
}
