import { rateScale, type ImagePrice } from '../model-catalog/runtime.ts'

type Details = { text_tokens?: number; image_tokens?: number }
type Usage = {
  input_tokens?: number
  output_tokens?: number
  total_tokens?: number
  input_tokens_details?: Details
  output_tokens_details?: Details
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

// Direct, non-streaming Images requests use the Standard rates. The optional output
// breakdown, when present, must confirm the image-only output of this adapter.
// 直接调用 Images 接口使用标准费率。若上游拆分了输出，需核对输出全部是图片。
export function imageUsage(raw: unknown, price?: ImagePrice) {
  const usage: Usage = {}
  const unknown = (reason: string) => ({ usage, cost: null, cost_unavailable_reason: reason })
  if (!record(raw)) return unknown('usage_missing')
  for (const key of ['input_tokens', 'output_tokens', 'total_tokens'] as const) {
    if (count(raw[key])) usage[key] = raw[key]
  }
  for (const key of ['input_tokens_details', 'output_tokens_details'] as const) {
    const data = raw[key]
    if (!record(data)) continue
    const details: Details = {}
    if (count(data.text_tokens)) details.text_tokens = data.text_tokens
    if (count(data.image_tokens)) details.image_tokens = data.image_tokens
    usage[key] = details
  }
  if (!price) return unknown('pricing_missing')
  const input = usage.input_tokens_details
  const output = usage.output_tokens
  const breakdown = usage.output_tokens_details
  if (!count(input?.text_tokens) || !count(input?.image_tokens) || !count(output)
    || !count(usage.input_tokens) || !count(usage.total_tokens)) return unknown('usage_incomplete')
  if (input.text_tokens + input.image_tokens !== usage.input_tokens
    || usage.input_tokens + output !== usage.total_tokens
    || (raw.output_tokens_details !== undefined && (breakdown?.text_tokens !== 0 || breakdown.image_tokens !== output))) {
    return unknown('usage_inconsistent')
  }
  // Accumulate integer fractions of a microdollar and convert once at the result boundary.
  // 按整数累加，输出时再统一换算成美元。
  const units = (tokens: number, rate: number) => tokens * Math.round(rate * rateScale)
  const text = units(input.text_tokens, price.textInput)
  const image = units(input.image_tokens, price.imageInput)
  const generated = units(output, price.imageOutput)
  const total = text + image + generated
  if (!Number.isSafeInteger(total)) return unknown('amount_out_of_range')
  const usd = (n: number) => n / (rateScale * 1_000_000)
  return {
    usage,
    cost: {
      estimated: true, currency: 'USD', price_date: price.asOf, total_usd: usd(total),
      text_input_usd: usd(text), image_input_usd: usd(image), image_output_usd: usd(generated),
    },
  }
}
