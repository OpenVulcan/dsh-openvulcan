import { registries, sourceOf, setPackageMode, downloadSettings, downloadPlan, measureSources } from 'vulcanskills/core'
import { endpoint } from './contracts.ts'
import { installResponse, progressType } from './progress.ts'

// DSH may launch pnpm to resolve the active profile. Share that lookup between tool calls.
// DSH 可能启动 pnpm 解析当前配置，相邻工具调用共用查询结果。
const profiles = new WeakMap()
const profileLifetime = 30_000

// Only the host can supply a registry. Requests select a known name, never a URL.
// 只接受宿主提供的源和预定义名称，客户端不能指定下载网址。
export async function resolveSource(host, choice, refresh = true) {
  if (choice === 'npm' || choice === 'mirror') return choice
  if (choice !== 'host') throw new Error('Unknown skill registry.')
  const manager = host.get?.('pluginManager')
  if (!manager) return 'npm'
  let profile = profiles.get(manager)
  if (!profile || (profile.expires && (refresh || profile.expires <= Date.now()))) {
    profile = { value: manager.registries(), expires: 0 }
    profiles.set(manager, profile)
    try {
      await profile.value
      profile.expires = Date.now() + profileLifetime
    } catch (error) {
      profiles.delete(manager)
      throw error
    }
  }
  const { registry, resolved } = await profile.value
  const url = registry ?? resolved
  if (url == null) return 'npm'
  const selected = Object.keys(registries).find(key => registries[key] === new URL(url).href)
  if (!selected) throw new Error('This DSH registry is not approved for native skills. Choose npm or npmmirror.')
  return selected
}

export async function runtimeDownloads(host, state) {
  const settings = downloadSettings(state.downloads)
  // A private host registry must not prevent local use or explicitly selected public resources.
  // 私有宿主源不阻止本地使用和单独选择了公共源的资源。
  const base = await resolveSource(host, settings.preset, false).catch(() => undefined)
  return downloadPlan(settings, base)
}

export function manage(ctx, store, refresh, standalone, runtime, prompts) {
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
          const state = await store.state()
          // Old clients sent a per-request registry. Only an explicit settings edit is persisted.
          // 旧客户端逐次提供源，只有明确修改设置才持久化。
          const settings = downloadSettings(input.action === 'sources' ? input.settings :
            state.downloads ?? (input.registry ? { preset: input.registry, overrides: {}, automatic: true } : undefined))
          if (input.action === 'sources') {
            if (!input.settings) throw new Error('Missing download settings.')
            await store.mutate(current => { current.downloads = settings }, signal)
          }
          const remote = ['checkRelease', 'installOfficial', 'prepare'].includes(input.action) ||
            (input.action === 'install' && typeof input.source === 'string' && input.source.startsWith('npm:'))
          let resolved
          try { resolved = await resolveSource(host, settings.preset, remote || input.action === 'list' || input.action === 'sources') }
          catch (error) { if (remote && !settings.overrides.skills && input.action !== 'prepare') throw error }
          const source = settings.overrides.skills ?? resolved
          usingMirror = source === 'mirror'
          if (source && !stores.has(source)) stores.set(source, store.forRegistry(source))
          const selected = stores.get(source) ?? store
          const catalog = async () => ({
            legacy, standalone, writable, skills: [...await refresh(), ...await prompts?.catalog(signal) ?? []], official: legacy ? [] : await selected.official(),
            settings, resolved,
          })
          if (input.action === 'measure') return Response.json({ ...await catalog(), speeds: await measureSources(signal) }, { headers })
          if (['installOfficial', 'install', 'prepare', 'checkRelease'].includes(input.action)) {
            const install = async (signal, onProgress) => {
              const plan = downloadPlan(settings, resolved, event => {
                if (event.phase === 'switch' && event.resource === 'skills') usingMirror = event.to === 'mirror'
                onProgress?.(event)
              })
              const options = { signal, onProgress, plan }
              if (input.action === 'prepare') {
                const record = store.find(state, input.id)
                if (!record.enabled || record.source.kind === 'official') throw new Error('Expected an enabled runtime skill.')
                const pkg = { record, ...await store.open(record) }
                const managed = Object.entries(pkg.manifest.runtimes ?? {}).filter(([, spec]) => spec.dependencies !== 'host')
                if (!managed.length) throw new Error('This skill has no managed runtime to prepare.')
                for (const [language] of managed) {
                  await runtime.environments.resolve(pkg, language, state.registry, signal, plan)
                }
              } else if (input.action === 'checkRelease') {
                await selected.checkRelease(input.id, signal, 'latest', undefined, plan)
              } else if (input.action === 'install') {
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
            case 'list': case 'sources': break
            case 'installPrompt':
              await prompts.change(input, signal)
              break
            case 'enabled':
              if (typeof input.enabled !== 'boolean') throw new Error('Expected a boolean.')
              if (input.id?.startsWith('prompt:')) await prompts.change(input, signal)
              else await store.setEnabled(input.id, input.enabled)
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
              if (input.id?.startsWith('prompt:')) await prompts.change(input, signal)
              else await store.uninstall(input.id)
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
