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
import { mediaStream, type MediaProgress } from './media-stream.ts'
import { catalogPath, maxImportBytes } from './routes.ts'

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

export function installCatalog(ctx: Context, onChange: () => void, media: (support: boolean, progress?: MediaProgress) => Promise<MediaProvider[]>) {
  const home = resolve(process.env.DSH_HOME || join(homedir(), '.dsh'))
  let active = true
  const catalog = new Catalog(home, seed.publicKey, seed.index as Index, seed.documents, () => {
    if (!active) return
    ctx.emit('llm/models-updated', planId)
    onChange()
  })
  // Opening the host restores signed files locally. Only explicit update/install actions contact npm.
  // 启动只恢复已验签的本地清单，仅用户更新或安装时访问 npm。
  ctx.effect(() => () => { active = false }, 'OpenVulcan catalog')
  const restored = catalog.restore().catch(() => { if (active) ctx.logger.warn('Could not restore the signed model catalog.') })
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
            const load = async (progress?: MediaProgress) => {
              progress?.('mediaLoadCatalog')
              await restored
              if (body.refresh === true) await catalog.restore()
              request.signal.throwIfAborted()
              return media(body.support === true, progress)
            }
            if (body.stream === true) return mediaStream(load)
            return Response.json(await load(), { headers: { 'Cache-Control': 'no-store' } })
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
