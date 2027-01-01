import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { exposeFeature } from './feature.ts'
import { gitPath, commitLimit } from '../../git/contracts.ts'
import { connect } from '../../git/ownership.ts'
import { NativeTree } from '../../git/native.ts'
import { GitService } from '../../git/service.ts'

export { Config } from './feature.ts'
export const inject = [
  'openvulcanControl',
  'connection',
  'loader',
  'workspaceRegistry',
  'workingDirectory',
  'agents',
  'fs',
  'subprocess',
  'sandbox',
  'sandboxPolicy',
  'llm',
]

declare module '@deepseek-ai/cordis' {
  interface Context {
    openvulcanGit: GitService
  }
}

export function apply(ctx: Context) {
  exposeFeature(ctx)
  const profile = (ctx.get('profileContext') as { dir: string } | undefined)?.dir
  if (!profile) return
  const service = new GitService(ctx, profile)
  ctx.provide('openvulcanGit', service)
  ctx.effect(() => () => service.dispose())
  const owner = ctx.fiber.entry && connect(ctx, new NativeTree(ctx, service))
  ctx.effect(() =>
    ctx.connection.fetch.register({
      path: gitPath,
      methods: ['POST'],
      requestBody: 'buffered',
      async fetch(request) {
        if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
        const body = await request.text()
        if (body.length > commitLimit * 6 + 1024) return new Response(null, { status: 413 })
        let input
        try {
          input = JSON.parse(body)
        } catch {
          return new Response(null, { status: 400 })
        }
        if (input?.action === 'state') return Response.json({ phase: owner?.phase ?? 'unsupported' })
        if (owner?.phase !== 'active') return Response.json({ issue: 'unavailable' }, { status: 409 })
        try {
          const value = await service.request(input, request.signal)
          return Response.json(value, { headers: { 'Cache-Control': 'no-store' } })
        } catch (error) {
          const message = error instanceof Error ? error.message : ''
          return Response.json({ issue: /^[a-z-]{1,50}$/.test(message) ? message : 'command-failed' }, { status: 409 })
        }
      },
    }),
  )
}
