import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-text-to-speech'
import type {} from '@deepseek-ai/dsh-experimental-speech-to-text'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { applyManifest, localInfo } from '../media/local.ts'
import { utilityChoices } from '../media/utilities.ts'
import type { MediaProvider } from '../media/catalog.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import { Catalog, type Index, type Snapshot } from './runtime.ts'
import seed from './builtin.json' with { type: 'json' }
import { catalogPath, maxImportBytes } from './routes.ts'

const refreshInterval = 6 * 60 * 60 * 1000

// Settings projects only volatile fields. The reader's provider and the recognizer's
// automatic order are composition settings, owned by Harness.
// 普通设置只提供可热更新的字段。朗读服务和转写自动顺序由宿主的插件配置管理。
function voiceProviders(ctx: Context) {
  const tts = ctx.get('textToSpeech')?.snapshot()
  const stt = ctx.get('speechToText')?.snapshot()
  const entries = ctx.configEditor.entries()
  const order = entries.find(e => e.options.id === 'speech-to-text')?.options.config?.autoOrder
  const choice = ({ id, name }: { id: string; name: string }) => ({ id, name })
  return {
    textToSpeech: tts && { providers: tts.providers.map(choice), selected: tts.selected },
    speechToText: stt && { providers: stt.providers.map(choice), automatic: Array.isArray(order) && order.length > 0 },
  }
}

async function selectReader(ctx: Context, previous: unknown, id: unknown) {
  const entry = ctx.configEditor.entries().find(e => e.options.id === 'text-to-speech'
    && e.options.name === '@deepseek-ai/dsh-text-to-speech')
  if (!entry || !ctx.settings.writable || typeof id !== 'string' || typeof previous !== 'string') {
    throw new Error('Read-aloud configuration unavailable.')
  }
  await ctx.configEditor.edit(entry, current => {
    const reader = ctx.get('textToSpeech')?.snapshot()
    if (!reader || reader.selected !== previous || current.defaultProvider !== previous
      || !reader.providers.some(p => p.id === id)) throw new Error('Read-aloud provider changed.')
    return { ...current, defaultProvider: id }
  })
}

export function installCatalog(ctx: Context, onChange: () => void, media: (support: boolean) => Promise<MediaProvider[]>) {
  const home = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'))
  let active = true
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
  ctx.inject(['connection', 'settings', 'credentials', 'configEditor'], child => {
    child.effect(() => child.connection.fetch.register({
      path: catalogPath, methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
        try {
          const raw = await request.text()
          if (Buffer.byteLength(raw) > maxImportBytes) return new Response(null, { status: 413 })
          const body = JSON.parse(raw)
          if (body.action === 'utility-models') {
            return Response.json(await utilityChoices(child, catalog), { headers: { 'Cache-Control': 'no-store' } })
          }
          if (body.action === 'voice-providers') {
            return Response.json(voiceProviders(child), { headers: { 'Cache-Control': 'no-store' } })
          }
          if (body.action === 'select-reader') {
            request.signal.throwIfAborted()
            await selectReader(child, body.previous, body.id)
            return new Response(null, { status: 204 })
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
