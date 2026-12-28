import { registries, sourceOf, setPackageMode } from '@openvulcan/vulcanskills/core'
import { endpoint } from './contracts.ts'
import { installResponse, progressType } from './progress.ts'

// Only the host can supply a registry. Requests select a known name, never a URL.
// 只接受宿主提供的源和预定义名称，客户端不能指定下载网址。
export async function resolveSource(host, choice) {
  if (choice === 'npm' || choice === 'mirror') return choice
  if (choice !== 'host') throw new Error('Unknown skill registry.')
  const manager = host.get?.('pluginManager')
  if (!manager) return 'npm'
  const { registry, resolved } = await manager.registries()
  const url = registry ?? resolved
  if (url == null) return 'npm'
  const selected = Object.keys(registries).find(key => registries[key] === url)
  if (!selected) throw new Error('This DSH registry is not approved for native skills. Choose npm or npmmirror.')
  return selected
}

export function manage(ctx, store, refresh, standalone) {
  const legacy = Boolean(standalone)
  const lifetime = new AbortController()
  const stores = new Map()
  ctx.effect(() => () => lifetime.abort(), 'VulcanSkills installs')
  ctx.inject(['connection', 'settings'], host => {
    host.effect(() => host.connection.fetch.register({
      path: endpoint, methods: ['POST'], requestBody: 'buffered',
      async fetch(request) {
        if (request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
        const headers = { 'Cache-Control': 'no-store' }
        let usingMirror = false
        const failure = error => ({
          error: String(error.message).slice(0, 500),
          missingMirror: usingMirror && error.code === 'download_failed' && error.status === 404,
        })
        try {
          const input = await request.json()
          const writable = host.settings.writable && !legacy
          if (input.action !== 'list' && !writable) return new Response(null, { status: 403 })
          const signal = AbortSignal.any([request.signal, lifetime.signal])
          signal.throwIfAborted()
          const choice = input.registry ?? 'host'
          if (!['host', 'npm', 'mirror'].includes(choice)) throw new Error('Unknown skill registry.')
          const remote = ['checkRelease', 'installOfficial'].includes(input.action) ||
            (input.action === 'install' && typeof input.source === 'string' && input.source.startsWith('npm:'))
          if (remote) {
            const resolved = await resolveSource(host, choice)
            usingMirror = resolved === 'mirror'
            if (stores.get(choice)?.source !== resolved) stores.set(choice, { source: resolved, store: store.forRegistry(resolved) })
          }
          const selected = stores.get(choice)?.store ?? store
          const catalog = async () => ({
            legacy, standalone, writable, skills: await refresh(), official: legacy ? [] : await selected.official(),
          })
          if (input.action === 'installOfficial' || input.action === 'install') {
            const install = async (signal, onProgress) => {
              const options = { signal, onProgress }
              if (input.action === 'install') {
                await selected.install(await sourceOf(input.source, store.home), selected.registry.href, options)
              } else if (input.version === undefined) {
                await selected.installLatest(input.id, options)
              } else {
                await selected.installOfficial(input.id, input.version, options)
              }
              onProgress?.({ phase: 'refresh' })
              return catalog()
            }
            if (request.headers.get('accept') === progressType) return installResponse(signal, install, failure)
            return Response.json(await install(signal), { headers })
          }
          switch (input.action) {
            case 'list': break
            case 'checkRelease':
              await selected.checkRelease(input.id, signal)
              break
            case 'enabled':
              if (typeof input.enabled !== 'boolean') throw new Error('Expected a boolean.')
              await store.setEnabled(input.id, input.enabled)
              break
            case 'packageMode':
              await setPackageMode(store, input.id, input.mode)
              break
            case 'guideMode':
              await store.setGuideMode(input.id, input.mode)
              break
            case 'mode':
              await store.setMode(input.id, input.tool, input.mode)
              break
            case 'uninstall':
              await store.uninstall(input.id)
              break
            default: throw new Error('Unknown skill operation.')
          }
          return Response.json(await catalog(), { headers })
        } catch (error) {
          return Response.json(failure(error), { status: 409, headers })
        }
      },
    }))
  })
}
