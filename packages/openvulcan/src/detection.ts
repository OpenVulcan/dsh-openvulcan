import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { exposeFeature } from './feature.ts'
import { listedInputs } from '../../harness/details.ts'
import { detectionPath } from '../../detection/contracts.ts'
import { Fingerprints } from '../../detection/engine.ts'
import { detectionHandler } from '../../detection/host.ts'
import { quoteModel } from '../../usage/prices.ts'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl', 'llm', 'connection']

export function apply(ctx: Context) {
  exposeFeature(ctx)
  const handler = detectionHandler({
    listModels: (...args) => ctx.llm.listModels(...args),
    inputs: () => listedInputs(ctx.llm),
    prepareCall: (...args) => ctx.llm.prepareCall(...args),
    get attachments() { return ctx.get('attachments') },
  }, new Fingerprints(new URL('./detection-worker.mjs', import.meta.url)),
    () => ctx.get('openvulcanDetectionUsage'), async () => {
      const pricing = await ctx.get('openvulcanTaskPrices')?.()
      return quoteModel(id => ctx.get('openvulcanTaskService')?.(id) ?? id, pricing)
    })
  ctx.effect(() => handler.dispose)
  ctx.effect(() => ctx.connection.fetch.register({
    path: detectionPath, methods: ['POST'], requestBody: 'buffered', fetch: handler.fetch,
  }))
}
