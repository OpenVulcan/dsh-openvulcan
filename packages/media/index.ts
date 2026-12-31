import { imagePrices, imageRate } from './cost.ts'
import { meter } from './meter.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Catalog } from '../model-catalog/runtime.ts'
import type { Extension } from '../toolbox/index.ts'
import { imageFiles, mediaAccountChoice, preferredMedia } from './access.ts'
import { imageAccounts, openAIAccounts, openAIAccountKey } from './openai.ts'
import { fileLimits, requestImage } from './images.ts'
import { imageModels } from './catalog.ts'
import type { Visibility } from '../core/catalog.ts'
import { imageHelp, imageOptions } from './options.ts'
import { miniMaxExtension } from './minimax.ts'

function imageRequest({ provider, account, ...params }: Record<string, unknown>) {
  if (provider !== undefined && provider !== 'openai') throw new Error('Unknown image provider. Read image_gen help.')
  if (account !== undefined && (typeof account !== 'string' || !account)) throw new Error('Invalid OpenAI account.')
  return { account, params }
}

export function imageExtension(ctx: Context, catalog: Pick<Catalog, 'provider'>, flags: () => Visibility): Extension {
  const miniMax = miniMaxExtension(ctx, catalog, flags, 'image_gen')
  const provider = () => catalog.provider('openai')
  const models = () => imageModels(provider(), flags())
  async function offers(account?: string) {
    const selected = models()
    if (!selected.length) return []
    const prices = imagePrices(ctx)
    const rows = await openAIAccounts(ctx)
    return selected.flatMap(model => {
      const accounts = imageAccounts(ctx, model.key, rows).filter(a => !account || a.account === account)
      return accounts.length ? [{ ...model, accounts, pricing:imageRate(model.id,prices) }] : []
    })
  }
  return {
    name: 'image_gen',
    async available() { return (await offers()).length > 0 || await miniMax.available() },
    async help(params, policy) {
      if (params.provider === 'minimax' || params.provider === 'minimax-cn') return miniMax.help(params, policy)
      const requested = imageRequest(params)
      const available = await offers(requested.account)
      if (!available.length && !params.provider && !requested.account) return miniMax.help(params, policy)
      const instructions = {
        'full-access': 'Full access is active. Call run directly without a separate approval prompt.',
        'approval-required': 'Call run normally. Harness handles the required confirmation.',
        unavailable: 'Running requires a non-plan agent session.',
      }
      return { policy, instructions: instructions[policy], ...imageHelp(requested.params, available, preferredMedia(ctx, 'image_gen')), fileLimits,
        minimax: await miniMax.help({}, policy) }
    },
    preview(params) {
      if (params.provider === 'minimax' || params.provider === 'minimax-cn') return miniMax.preview!(params)
      const requested = imageRequest(params)
      const opts = imageOptions(requested.params, models())
      const account = requested.account ?? mediaAccountChoice(ctx, 'openai/images/' + opts.body.model)
      const uploads = [...opts.sources, ...(opts.overlayPath ? [opts.overlayPath] : [])]
      return 'OpenAI API · ' + opts.action + ' · ' + opts.body.model + ' · 1 image\n'
        + (account ? 'Account: ' + JSON.stringify(account) + '\n' : '')
        + (uploads.length ? 'Upload: ' + JSON.stringify(uploads) + '\n' : '')
        + 'Output: ' + JSON.stringify(opts.output)
    },
    async run(params, exec, checkApproval) {
      if (params.provider === 'minimax' || params.provider === 'minimax-cn') return miniMax.run(params, exec, checkApproval)
      const current = provider()
      const requested = imageRequest(params)
      const options = imageOptions(requested.params, imageModels(current, flags()))
      const offer = (await offers(requested.account)).find(m => m.id === options.body.model)
      if (!offer || offer.accounts.length !== 1) throw new Error('Select one available OpenAI account. Read image_gen help.')
      const account = offer.accounts[0]!.account
      const choice = mediaAccountChoice(ctx, offer.key)
      const files = await imageFiles(ctx, exec, options.output)
      const prices = imagePrices(ctx)
      return requestImage(files, options, async () => {
        // Reading and normalizing inputs can outlive the approved configuration.
        // 读图和转换期间配置仍可能改变，发起付费请求前再次确认。
        const key = await openAIAccountKey(ctx, account)
        checkApproval()
        if (current !== provider() || choice !== mediaAccountChoice(ctx, offer.key) || !models().some(model => model.id === options.body.model)) {
          throw new Error('The image model availability changed. Check image_gen help again.')
        }
        return key
      }, exec.signal, meter(ctx,'openai',account,offer.id,options.action === 'generate' ? 'image_gen' : 'image_edit', prices.time), prices)
    },
  }
}
