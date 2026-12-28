import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-text-to-speech'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { applyManifest, localInfo } from '../media/local.ts'
import type { MediaProvider } from '../media/catalog.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import { Catalog, type Index, type Snapshot } from './runtime.ts'
import seed from './builtin.json' with { type: 'json' }
import { catalogPath, maxImportBytes } from './routes.ts'

const refreshInterval = 6 * 60 * 60 * 1000

export function installCatalog(ctx: Context, onChange: () => void, media: (support: boolean) => Promise<MediaProvider[]>) {
  const home = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'))
  let active = true
  let speakers: (() => { id: string; name: string }[]) | undefined
  ctx.inject(['textToSpeech'], child => {
    const list = () => child.textToSpeech.snapshot().providers.map(({ id, name }) => ({ id, name }))
    speakers = list
    child.effect(() => () => { if (speakers === list) speakers = undefined }, 'OpenVulcan read-aloud choices')
  })
  const catalog = new Catalog(home, seed.publicKey, seed.index as Index, seed.documents, () => {
    if (!active) return
    ctx.emit('llm/models-updated', planId)
    onChange()
  })
  // Schedule from completion so a slow registry never leaves a backlog of refreshes.
  // 完成后再计时，避免网络缓慢时积压刷新。手动更新仍使用清单自身的串行队列。
  let timer: NodeJS.Timeout | undefined
  const refresh = async () => {
    try { await catalog.sync() }
    catch { if (active) ctx.logger.warn('Could not refresh the signed model catalog.') }
    if (active) timer = setTimeout(refresh, refreshInterval).unref()
  }
  ctx.effect(() => () => { active = false; clearTimeout(timer) }, 'OpenVulcan catalog')
  void refresh()
  ctx.inject(['connection', 'settings', 'credentials'], child => {
    child.effect(() => child.connection.fetch.register({
      path: catalogPath, methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
        try {
          const raw = await request.text()
          if (Buffer.byteLength(raw) > maxImportBytes) return new Response(null, { status: 413 })
          const body = JSON.parse(raw)
          if (body.action === 'speakers') {
            return Response.json(speakers?.() ?? [], { headers: { 'Cache-Control': 'no-store' } })
          }
          if (body.action === 'local-media') {
            const response = body.mode === 'read' ? await localInfo(child, catalog)
              : body.mode === 'preview' || body.mode === 'save'
                ? await applyManifest(child, catalog, body.manifest, body.revision, body.digest,
                  body.mode === 'save' ? () => request.signal.throwIfAborted() : undefined)
                : undefined
            if (!response) return new Response(null, { status: 400 })
            return Response.json(response, { headers: { 'Cache-Control': 'no-store' } })
          }
          if (body.action === 'media') {
            await catalog.restore()
            return Response.json(await media(body.support === true), { headers: { 'Cache-Control': 'no-store' } })
          }
          if (body.action === 'status') await catalog.restore()
          else if (body.action === 'update') await catalog.sync()
          else if (body.action === 'install' && typeof body.id === 'string') await catalog.sync(body.id)
          else if (body.action === 'import') {
            const snapshot: Snapshot = body.snapshot
            const { provider } = JSON.parse(snapshot.document)
            await catalog.importSnapshot(provider, snapshot)
          } else return new Response(null, { status: 400 })
          return Response.json(catalog.info(), { headers: { 'Cache-Control': 'no-store' } })
        } catch { return new Response(null, { status: 409 }) }
      },
    }))
  })
  return catalog
}
