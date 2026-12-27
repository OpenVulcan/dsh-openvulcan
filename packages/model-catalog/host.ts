import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-text-to-speech'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { builtinProviders, getBuiltinModels } from '@earendil-works/pi-ai/providers/all'
import { applyManifest, localInfo } from '../media/local.ts'
import type { MediaProvider } from '../media/catalog.ts'
import type { NativeCatalog } from '../harness/native.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import { Catalog, type Index, type Snapshot } from './runtime.ts'
import seed from './builtin.json' with { type: 'json' }
import { catalogPath, maxImportBytes } from './routes.ts'

// Only infer a protocol when the running Harness catalog is unanimous.
// 仅在当前 Harness 的内置模型协议一致时，才允许按原生默认协议补充配置。
export function nativeResponses(catalog: Catalog) {
  const targets = new Set(catalog.info().providers.flatMap(item =>
    item.installed?.entries.filter(e => e.binding.kind === 'native').map(e => e.binding.providerId) ?? []))
  if (!targets.size) return []
  return builtinProviders().flatMap(({ id }) => {
    if (!targets.has(id)) return []
    const models = getBuiltinModels(id as Parameters<typeof getBuiltinModels>[0])
    return models.length && models.every(m => m.api === 'openai-responses') ? [id] : []
  })
}

// Per-model APIs come from the running pi-ai catalog. A missing model may only
// inherit a single protocol and the exact same endpoint from every installed model.
// 按当前宿主内置目录核对每个型号的协议，缺失型号只能继承一致的协议和完整基础地址。
export function nativeModels(catalog: Pick<Catalog, 'info'>): NativeCatalog {
  const targets = new Set(catalog.info().providers.flatMap(item =>
    item.installed?.entries.filter(e => e.binding.kind === 'native').map(e => e.binding.providerId) ?? []))
  return Object.fromEntries(builtinProviders().flatMap(provider => {
    if (!targets.has(provider.id)) return []
    const models = getBuiltinModels(provider.id as Parameters<typeof getBuiltinModels>[0])
    const first = models[0]
    const api = first && ['openai-completions', 'openai-responses', 'anthropic-messages', 'google-generative-ai'].includes(first.api)
      && models.every(model => model.api === first.api) ? first.api : undefined
    const baseURL = api && first && models.every(model => model.baseUrl === first.baseUrl)
      && provider.baseUrl === first.baseUrl ? first.baseUrl : undefined
    return [[provider.id, { models: models.map(model => ({ id: model.id, api: model.api })),
      ...(api ? { api } : {}), ...(baseURL ? { baseURL } : {}) }]]
  }))
}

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
  ctx.effect(() => () => { active = false }, 'OpenVulcan catalog')
  // Startup never waits on npm. Reading the model directory also discovers external npx updates.
  // 启动不等待网络，打开目录时同时读取 npx 更新的缓存。
  void catalog.sync()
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
          return Response.json({ ...catalog.info(), nativeResponses: nativeResponses(catalog), nativeModels: nativeModels(catalog) }, { headers: { 'Cache-Control': 'no-store' } })
        } catch { return new Response(null, { status: 409 }) }
      },
    }))
  })
  return catalog
}
