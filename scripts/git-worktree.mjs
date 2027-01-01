import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, dirname } from 'node:path'

// DSH sends worktree choices from the UI through WorktreeCreations, while
// the AI tool calls create()/enter()/exit() directly. Mark only the former
// callbacks. Nothing in a tool request can supply this module-local symbol.
// 仅标记 DSH 界面登记的工作树请求。AI 工具直接调用的方法不带标记。
export function worktreeAdapter(forgeDir) {
  const entry = createRequire(join(forgeDir, 'index.ts')).resolve('@deepseek-ai/dsh-experimental-worktree/src/index.ts')
  const dir = dirname(entry)
  return {
    name: 'worktree-ui-requests',
    setup(builder) {
      builder.onResolve({ filter: /^display-worktree$/ }, () => ({ path: entry }))
      builder.onLoad({ filter: /[\\/]error\.ts$/ }, (args) => {
        if (args.path === join(dir, 'error.ts'))
          return {
            resolveDir: dir,
            contents: "export { WorktreeError } from '@deepseek-ai/dsh-experimental-worktree'",
          }
      })
      builder.onLoad({ filter: /[\\/]index\.ts$/ }, async (args) => {
        if (args.path !== entry) return
        let source = (await readFile(entry, 'utf8')).replaceAll('\r\n', '\n')
        const change = (key, edit) => {
          if (source.split(key).length !== 2) throw Error('Review DSH worktree contract: ' + key)
          source = source.replace(key, edit)
        }
        // Cordis renamed plugin to use between the two supported DSH releases.
        change('const stateOwner = ctx.plugin(', "const stateOwner = ('use' in ctx ? ctx.use : ctx.plugin).call(ctx,")
        change(
          'await this.ctx.plugin(sandboxPolicyGit)',
          "await ('use' in ctx ? ctx.use : ctx.plugin).call(ctx,sandboxPolicyGit)",
        )
        for (const action of ['create', 'restore']) {
          const before = 'this.' + action + '(agent, request, signal, onPhase)'
          change(before, before.slice(0, -1) + ', uiRequest)')
          const call =
            action === 'create'
              ? 'this.createCheckout(agent, this.resolve(agent, request), operationSignal, onPhase)'
              : 'this.restoreCheckout(agent, request, operationSignal, onPhase)'
          change(call, call.slice(0, -1) + ', origin)')
        }
        const signatures = /^(    onPhase\??: .*void(?:\) \| undefined)?,)$/gm
        if (source.match(signatures)?.length !== 4) throw Error('Review DSH worktree request signatures')
        source = source.replace(signatures, '$1\n    origin?: symbol,')
        change(
          'const policy = this.ctx.sandboxPolicy.resolve({ session: agent.session })\n    const run = this.gitRunner(policy, signal)',
          "const policy = origin === uiRequest ? {mode:'danger-full-access',workspaceRoot:cwd} : this.ctx.sandboxPolicy.resolve({session:agent.session})\n    const run = this.gitRunner(policy, signal)",
        )
        change(
          'const policy = this.sourcePolicy(agent.session, repositoryRoot)',
          "const policy = origin === uiRequest ? {mode:'danger-full-access',workspaceRoot:repositoryRoot} : this.sourcePolicy(agent.session, repositoryRoot)",
        )
        return { loader: 'ts', contents: "const uiRequest = Symbol('worktree-ui-request')\n" + source }
      })
    },
  }
}
