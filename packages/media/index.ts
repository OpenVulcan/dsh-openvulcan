import type { Context } from '@deepseek-ai/cordis'
import type { Catalog } from '../model-catalog/runtime.ts'
import type { Extension } from '../toolbox/index.ts'
import { hasOpenAIKey, imageFiles, openAIKey, preferredMedia } from './access.ts'
import { fileLimits, requestImage } from './images.ts'
import { imageModels } from './catalog.ts'
import type { Visibility } from '../core/catalog.ts'
import { imageHelp, imageOptions } from './options.ts'
import { miniMaxExtension } from './minimax.ts'

export function imageExtension(ctx: Context, catalog: Pick<Catalog, 'provider'>, flags: () => Visibility): Extension {
  const miniMax = miniMaxExtension(ctx, catalog, flags, 'image_gen')
  const provider = () => catalog.provider('openai')
  const models = () => imageModels(provider(), flags())
  return {
    name: 'image_gen',
    async available() { return models().length > 0 && await hasOpenAIKey(ctx) || await miniMax.available() },
    async help(params, policy) {
      if (params.provider === 'minimax' || params.provider === 'minimax-cn') return miniMax.help(params, policy)
      if (params.provider !== undefined) throw new Error('Unknown image provider. Read image_gen help.')
      if (!models().length || !await hasOpenAIKey(ctx)) return miniMax.help(params, policy)
      const instructions = {
        'full-access': 'Full access is active. Call run directly without a separate approval prompt.',
        'approval-required': 'Call run normally. Harness handles the required confirmation.',
        unavailable: 'Running requires a non-plan agent session.',
      }
      return { policy, instructions: instructions[policy], ...imageHelp(params, models(), preferredMedia(ctx, 'image_gen')), fileLimits,
        minimax: await miniMax.help({}, policy) }
    },
    preview(params) {
      if (params.provider === 'minimax' || params.provider === 'minimax-cn') return miniMax.preview!(params)
      const opts = imageOptions(params, models())
      const uploads = [...opts.sources, ...(opts.overlayPath ? [opts.overlayPath] : [])]
      return 'OpenAI API · ' + opts.action + ' · ' + opts.body.model + ' · 1 image\n'
        + (uploads.length ? 'Upload: ' + JSON.stringify(uploads) + '\n' : '')
        + 'Output: ' + JSON.stringify(opts.output)
    },
    async run(params, exec, checkApproval) {
      if (params.provider === 'minimax' || params.provider === 'minimax-cn') return miniMax.run(params, exec, checkApproval)
      const current = provider()
      const options = imageOptions(params, imageModels(current, flags()))
      const files = await imageFiles(ctx, exec, options.output)
      return requestImage(files, options, async () => {
        // Reading and normalizing inputs can outlive the approved configuration.
        // 读图和转换期间配置仍可能改变，发起付费请求前再次确认。
        const key = await openAIKey(ctx)
        checkApproval()
        if (current !== provider() || !models().some(model => model.id === options.body.model)) {
          throw new Error('The image model availability changed. Check image_gen help again.')
        }
        return key
      }, exec.signal)
    },
  }
}
