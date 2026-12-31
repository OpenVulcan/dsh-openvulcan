import type { Context } from '@deepseek-ai/cordis'
import type { MediaPrice } from '../model-catalog/pricing.ts'
import { indexMedia, mediaEstimate } from '../usage/media-price.ts'
import builtin from '../usage/media-prices.json' with { type:'json' }
import { measurements } from './meter.ts'

type PriceData = { updated:number; media?:MediaPrice[] }
declare module '@deepseek-ai/cordis' {
  interface Context { openvulcanMediaPrices: () => PriceData }
}

// Use the verified live snapshot when statistics is running. The packaged copy is checked at build time.
// 统计插件启用时共享已验签的实时快照，停用时使用构建时校验的随包目录。
export function imagePrices(ctx?: Context, time = Date.now()) {
  const getPrices = ctx?.get?.('openvulcanMediaPrices')
  const snapshot = getPrices?.() ?? builtin as PriceData
  return { table:indexMedia(snapshot.media), time, date:new Date(snapshot.updated).toISOString().slice(0,10) }
}
type Prices = ReturnType<typeof imagePrices>
export function imageRate(model:string, prices:Prices) {
  const { rule } = mediaEstimate(prices.table,model,{service:'openai',action:'image_gen',status:'completed',amounts:{}},prices.time)
  if (rule?.currency !== 'USD') return
  const { textIn, imageIn, imageOut, textRead, imageRead } = rule.rates
  if (textIn === undefined || imageIn === undefined || imageOut === undefined) return
  return { unit:'usd-per-million-tokens' as const, asOf:prices.date, textInput:textIn, imageInput:imageIn,
    imageOutput:imageOut, textRead, imageRead }
}

function counts(raw:unknown, keys:string[]) {
  const out:Record<string,number> = {}
  if (raw && typeof raw==='object' && !Array.isArray(raw)) for (const key of keys) {
    const n = (raw as Record<string,unknown>)[key]
    if (typeof n==='number' && Number.isSafeInteger(n) && n>=0) out[key] = n
  }
  return out
}

export function imageUsage(raw: unknown, model:string, prices:Prices, action='image_gen') {
  const usage:Record<string,unknown> = counts(raw,['input_tokens','output_tokens','total_tokens','cached_tokens'])
  const unknown = (reason: string) => ({ usage, cost: null, cost_unavailable_reason: reason })
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) return unknown('usage_missing')
  for (const key of ['input_tokens_details','output_tokens_details']) {
    const data = (raw as Record<string,unknown>)[key]
    if (!data || typeof data!=='object' || Array.isArray(data)) continue
    const details:Record<string,unknown> = counts(data,['text_tokens','image_tokens','cached_tokens'])
    if ('cached_tokens_details' in data) details.cached_tokens_details = counts(data.cached_tokens_details,['text_tokens','image_tokens'])
    usage[key] = details
  }
  const detail = measurements({usage:raw},action,{},model)
  const quote = mediaEstimate(prices.table,model,{service:'openai',action,status:'completed',...detail},prices.time)
  if (quote.rule?.currency !== 'USD') return unknown('pricing_missing')
  if (quote.cost === undefined) return unknown(quote.missing==='overflow'?'amount_out_of_range':'usage_incomplete')
  const part = (unit:string) => quote.lines?.find(line=>line.unit===unit)?.cost ?? 0
  return {
    usage,
    cost: {
      estimated:true, currency:'USD', price_date:prices.date, total_usd:quote.cost,
      text_input_usd:part('textIn'), image_input_usd:part('imageIn'), image_output_usd:part('imageOut'),
      ...(detail.amounts.read && { text_cache_usd:part('textRead'), image_cache_usd:part('imageRead') }),
    },
  }
}
