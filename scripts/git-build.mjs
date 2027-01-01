import { worktreeAdapter } from './git-worktree.mjs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { build } from 'esbuild'

// Compile the MIT-licensed controller matching the host contract. The adapter
// is scoped to the UI module graph, never to a host module or agent tool.
// 仅在界面控制器的构建范围内替换探测和运行器，不修改宿主依赖或 AI 工具。
export async function gitHost() {
  const src = dirname(
    createRequire(import.meta.url).resolve('@deepseek-ai/dsh-experimental-client-ui-forge/src/panel.ts'),
  )
  const license = await readFile(join(src, '../LICENSE'), 'utf8')
  const result = await build({
    stdin: {
      contents: `
        export { WorktreeService } from "display-worktree"
        export { ForgePanelController } from "./index.ts"
        export { SessionPanel } from "./panel.ts"
        export { gitIn, gitUnconfined } from "./git.ts"
        export { ownerView } from "display-git"
        export { parseRemotes } from "./parse.ts"
        export { parseNumstat } from "./diff.ts"
        export { DIFF, diffFilterOverrides, forkPoint } from "./local-diff.ts"
        export { decodeText } from "@deepseek-ai/dsh-util-text-detection"
        export function createdWorktree(ctx, session) {
          return ctx.get("worktrees")?.sessionState(session)?.created ?? null
        }`,
      resolveDir: src,
    },
    plugins: [
      worktreeAdapter(src),
      {
        name: 'shared-git-checkout',
        setup(builder) {
          builder.onResolve({ filter: /^display-git$/ }, () => ({ namespace: 'probe', path: 'git' }))
          builder.onResolve({ filter: /^\.\/git\.ts$/ }, (args) => {
            if (args.namespace === 'file' && args.importer !== '<stdin>') return { namespace: 'probe', path: 'git' }
          })
          builder.onResolve({ filter: /^\.\/local-diff\.ts$/ }, (args) =>
            args.importer === join(src, 'panel.ts') ? { namespace: 'probe', path: 'badge' } : undefined,
          )
          builder.onLoad({ filter: /^badge$/, namespace: 'probe' }, () => ({
            // Reinspection (including each tool result) only projects a cached visible-panel measurement.
            // 工具结果触发的检出检查只投影已有结果，不读取工作树正文。
            contents:
              'export function localChanges(ctx, config, session, inspection) { return ctx.openvulcanGit.localChanges(session, inspection.checkout) }',
          }))
          builder.onLoad({ filter: /[\\/]local-diff\.ts$/ }, async (args) => {
            if (args.path !== join(src, 'local-diff.ts')) return
            const input = await readFile(args.path, 'utf8')
            return { loader: 'ts', contents: input + '\nexport { DIFF, diffFilterOverrides }' }
          })
          builder.onLoad({ filter: /^git$/, namespace: 'probe' }, () => ({
            resolveDir: src,
            contents: `
            export * from './git.ts'
            import { gitIn as sessionGit, gitUnconfined } from './git.ts'
            import { principalOf } from '@deepseek-ai/dsh-typert-protocol'
            export function ownerView(ctx) {
              const principal = principalOf(ctx.invocation)
              return principal === undefined || principal.kind === 'owner'
            }
            export function gitIn(ctx, config, session, cwd, signal) {
              return ownerView(ctx) && !ctx.workingDirectory.host(session)
                ? gitUnconfined(ctx, config, cwd, signal)
                : sessionGit(ctx, config, session, cwd, signal)
            }
            export function inspectCheckout(ctx, config, session, cwd, signal) {
              return ctx.openvulcanGit.inspect(session, cwd, signal)
            }
          `,
          }))
          // User-initiated writes must run the repository's normal commit/push hooks.
          // 后台查询沿用宿主安全前缀。用户主动提交和推送时保留仓库钩子。
          builder.onLoad({ filter: /[\\/]git\.ts$/ }, async (args) => {
            if (args.path !== join(src, 'git.ts')) return
            const input = await readFile(args.path, 'utf8')
            const command = 'const command = [program, ...GIT_PREFIX, ...args]'
            if (!input.includes(command)) throw Error('Review DSH Git runner changes before building.')
            return {
              loader: 'ts',
              contents: input.replace(
                command,
                'const command = config.userWrite ? [program, ...args] : [program, ...GIT_PREFIX, ...args]',
              ),
            }
          })
        },
      },
    ],
    write: false,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    packages: 'external',
  })
  return {
    name: 'openvulcan-git-host',
    setup(builder) {
      builder.onResolve({ filter: /^openvulcan:git-host$/ }, () => ({ namespace: 'git', path: 'host' }))
      builder.onLoad({ filter: /.*/, namespace: 'git' }, () => ({
        resolveDir: src,
        contents:
          '/*! @deepseek-ai/dsh-experimental-client-ui-forge + @deepseek-ai/dsh-experimental-worktree\n' +
          license +
          '\n*/\n' +
          result.outputFiles[0].text,
      }))
    },
  }
}
