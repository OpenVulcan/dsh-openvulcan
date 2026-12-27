import type { Context } from '@deepseek-ai/cordis'
import type { Catalog } from '../model-catalog/runtime.ts'
import type { Extension } from '../toolbox/index.ts'
import { hasOpenAIKey, imageFiles, openAIKey } from './access.ts'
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
    skill: {
      name: 'openvulcan-image-gen',
      description: 'Generate or edit local images with configured OpenAI or MiniMax image models.',
      content: [
        'Use vulcan_tools_call to generate or edit a raster image. Call {"name":"image_gen","type":"help","params":{}} first.',
        'For one model, pass its exact model ID in params.model to help. Use only actions and options listed there.',
        'MiniMax models require their listed provider (minimax or minimax-cn) and account. Use MiniMax-specific help before calling run.',
        'For type run, set name to image_gen and supply params with action (generate or edit), model, prompt, and a new workspace-relative output filename.',
        'For edits supply images in order, first the target then reference files. An optional matching transparent PNG mask or markup applies to the first image.',
        'Use local filenames, never keys, URLs or encoded data. Each run requests one paid image.',
        'With Full access, run directly even when approval prompts are disabled. Otherwise Harness handles the confirmation. Do not ask separately.',
        'Report the path, usage and cost.total_usd as a USD estimate based on the actual token counts. If cost is null, report it as unknown. Never call an estimate the settled charge.',
        'If the outcome is uncertain, check the file and billing before considering another run.',
      ].join('\n'),
    },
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
      return { policy, instructions: instructions[policy], ...imageHelp(params, models()), fileLimits,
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
