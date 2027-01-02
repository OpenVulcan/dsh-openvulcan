import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { join } from 'node:path'
import { ArchiveManager, ArchiveError } from '../../archive/manager.ts'
import { archiveWriters } from '../../archive/writers.ts'
import { archivePath } from '../../archive/contracts.ts'
import { UsageLedger } from '../../usage/ledger.ts'
import { exposeFeature } from './feature.ts'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl','workspaceRegistry','sessionPersistence','connection']

export function apply(ctx: Context) {
  exposeFeature(ctx)
  let ledger: UsageLedger | undefined
  const manager = new ArchiveManager(ctx, () => ledger ??= new UsageLedger(
    join(resolveDshHome(),'openvulcan','usage'), ctx.sessionPersistence.persistenceId), archiveWriters(ctx))
  ctx.effect(() => () => {
    manager.dispose()
    ledger?.close()
  }, 'OpenVulcan archive usage')
  ctx.on('workspace/session-unarchiving', ({sessionId}) => manager.beforeRestore(sessionId))
  ctx.effect(() => ctx.connection.fetch.register({
    path: archivePath, methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.headers.get('x-openvulcan') !== '1') return new Response(null, {status:403})
      const text = await request.text()
      if (text.length > 1024 * 1024) return new Response(null, {status:413})
      let body
      try { body = JSON.parse(text) } catch { return new Response(null, {status:400}) }
      if (!['list','preview','delete','restore'].includes(body?.action)) return new Response(null, {status:400})
      try {
        const data = body.action === 'list' ? await manager.list() : await manager.run(body.action, body.ids, body.ticket)
        return Response.json(data, { headers: { 'Cache-Control': 'no-store' } })
      } catch (error) {
        return Response.json({issue:error instanceof ArchiveError ? error.issue : 'failed'}, {status:409})
      }
    },
  }))
}
