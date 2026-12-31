import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { exposeFeature } from './feature.ts'
import { detectionPath } from '../../detection/contracts.ts'
import { Fingerprints } from '../../detection/engine.ts'
import { detectionHandler } from '../../detection/host.ts'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl', 'llm', 'connection']

export function apply(ctx: Context) {
  exposeFeature(ctx)
  const handler = detectionHandler(ctx.llm, new Fingerprints(new URL('./detection-worker.mjs', import.meta.url)),
    () => ctx.get('openvulcanDetectionUsage'))
  ctx.effect(() => handler.dispose)
  ctx.effect(() => ctx.connection.fetch.register({
    path: detectionPath, methods: ['POST'], requestBody: 'buffered', fetch: handler.fetch,
  }))
}
