import type { Context } from '@deepseek-ai/cordis'
import type { Visibility } from '../core/catalog.ts'
import type { Catalog } from '../model-catalog/runtime.ts'
import { PortraitOutput, mediaAccountChoice, preferredMedia, type ImageExtension } from './access.ts'
import type { MediaProvider } from './catalog.ts'
import { portraitThumbnail } from './images.ts'
import { selectedMedia } from './list.ts'
import { enabledMediaRoutes, runMediaRoute } from './skills.ts'

type Target = {
  id: string
  label: string
  preferred: boolean
  run(prompt: string, output: PortraitOutput, check: () => void): Promise<unknown>
}

export function portraitService(ctx: Context, catalog: Pick<Catalog, 'info'>, flags: () => Visibility,
  providers: () => Promise<MediaProvider[]>, images: ImageExtension) {
  async function targets() {
    const [rows, routes] = await Promise.all([providers(), enabledMediaRoutes(ctx, catalog, flags)])
    const selected = selectedMedia(ctx, rows, 'image_gen')
    const preferred = preferredMedia(ctx, 'image_gen')
    const targets: Target[] = []
    for (const item of selected) {
      if (!('tool' in item) || item.tool !== 'image_gen') continue
      const { provider, model } = item
      const spec = rows.find(r => r.id === provider)?.models.find(m =>
        m.id === model && (m.operation ?? 'image_gen') === 'image_gen' && !m.local)
      if (!spec || (provider === 'openai' && !spec.actions.includes('generate'))) continue
      const chosen = mediaAccountChoice(ctx, spec.key)
      const format = provider === 'openai' ? spec.formats.includes('png') ? 'png' : spec.formats[0] : 'jpeg'
      if (!format) continue
      for (const { account, label } of spec.accounts ?? []) {
        if (chosen && chosen !== account) continue
        targets.push({
          id: JSON.stringify([spec.key, account]), label: [item.name, provider, label].join(' · '), preferred: item.default,
          run: (prompt, sink, check) => images.run({ provider, account, model, action: 'generate', prompt,
            output: 'portrait.' + format, ...(provider === 'openai' ? { size: '1024x1024' } : { aspect_ratio: '1:1' }) }, sink, check),
        })
      }
    }
    for (const route of routes) {
      const { rule, account, key, designImage } = route
      if (!account || rule.action !== 'image_gen' || rule.file || !JSON.stringify(rule.body).includes('"$prompt"')) continue
      const format = designImage ? designImage.formats[0] ?? 'png' : rule.result.format
      if (!format || !['jpg', 'jpeg', 'webp', 'png'].includes(format)) continue
      const square = designImage && Object.entries(designImage.generations).find(([, ratios]) => ratios.includes('1:1'))
      targets.push({
        id: JSON.stringify([key, account.account, rule.id, rule.model]),
        label: [rule.name, rule.provider, account.label].join(' · '), preferred: key === preferred,
        run: (prompt, sink, check) => runMediaRoute(ctx, flags, route, { id: rule.id, prompt, output: 'portrait.' + format,
          ...(square && { options: { resolution: square[0], aspect_ratio: '1:1' } }) }, sink, check),
      })
    }
    return targets.sort((a, b) => Number(b.preferred) - Number(a.preferred))
  }
  return {
    async list() { return (await targets()).map(({ id, label }) => ({ id, label })) },
    async generate(id: string, prompt: string, signal: AbortSignal, check: () => void, botKind: PortraitOutput['botKind']) {
      const selected = (await targets()).find(item => item.id === id)
      if (!selected) throw new Error('Portrait model or account unavailable.')
      const sink = new PortraitOutput(signal, botKind)
      check()
      await selected.run(prompt, sink, check)
      signal.throwIfAborted()
      return portraitThumbnail(sink.bytes())
    },
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context { openvulcanBotPortraits: ReturnType<typeof portraitService> }
}
