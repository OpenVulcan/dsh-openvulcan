import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gitHost } from './git-build.mjs'

// Stop before spawning a process. The two calls deliberately share the same
// read-only session and request, including a callback that an AI caller could pass.
// 在进程启动前截停。两种调用共用只读会话和相同回调，验证隔离与参数无关。
export async function checkGitScope(host) {
  const file = join(host, 'git-scope-' + process.pid + '.mjs')
  await build({
    stdin: {
      contents: "export {WorktreeService} from 'openvulcan:git-host'; export {Context} from '@deepseek-ai/cordis'",
      resolveDir: host,
    },
    bundle: true,
    platform: 'node',
    format: 'esm',
    packages: 'external',
    target: 'node24',
    plugins: [await gitHost()],
    outfile: file,
  })
  try {
    const { Context, WorktreeService } = await import(pathToFileURL(file).href)
    const ctx = new Context()
    try {
      const policy = { workspaceRoot: host, mode: 'read-only' }
      ctx.provide('sandboxPolicy', { resolve: () => policy })
      ctx.provide('workingDirectory', { host: () => undefined, ensure: async () => host })
      ctx.provide('sessionProjections', { register: async () => ({ dispose: async () => {} }) })
      ctx.provide('subprocess', {
        resolveExecutable: async (name) => name,
        spawn() {
          throw Error('host-initiated')
        },
      })
      ctx.provide('sandbox', {
        async confine(_command, p) {
          assert.equal(p.mode, 'read-only')
          throw Error('agent-confined')
        },
      })
      ctx.provide('fs', {})
      if ('use' in ctx) await ctx.use(WorktreeService)
      else await ctx.plugin(WorktreeService)
      const agent = { session: { id: 'session-fixture' } }
      const args = [agent, { name: 'test-branch' }, new AbortController().signal, () => {}]
      await assert.rejects(ctx.worktrees.create(...args), /agent-confined/)
      await assert.rejects(ctx.worktrees.creations.host.create(...args), /host-initiated/)
      await assert.rejects(ctx.worktrees.create(...args), /agent-confined/)
      assert.equal(policy.mode, 'read-only')
    } finally {
      await ctx.fiber.dispose()
    }
  } finally {
    await rm(file, { force: true })
  }
}
