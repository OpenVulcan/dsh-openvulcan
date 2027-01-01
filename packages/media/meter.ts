import { PortraitOutput, type MediaExecution } from './access.ts'
import { tokenPlanRegion } from '../model-catalog/runtime.ts'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { MediaAmounts } from '../model-catalog/pricing.ts'
import type { MediaDetail } from '../usage/media-price.ts'

type Event = { provider: string; model: string; time: number; id: string; detail: MediaDetail; resume?: boolean; botKind?: PortraitOutput['botKind'] }
declare module '@deepseek-ai/cordis' {
  interface Context { openvulcanMediaUsage: (event: Event) => void }
}
export type MediaEvent = Event
type Measure = Partial<Omit<MediaDetail,'action'|'service'|'status'>> & {
  status?: MediaDetail['status']; task?: string; resume?: boolean
}
export type Capture = (raw?: unknown, measure?: Measure) => void
const obj = (v: unknown): Record<string,unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string,unknown> : {}
const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined
const quantity = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined

// Keep only numerical meters. Never forward a response, input, credentials, URLs or file paths to the ledger.
// 只投影数值，不把原始响应、输入、凭据、网址或文件路径交给账本。
export function measurements(raw: unknown, action: string, supplied: MediaAmounts = {}, model = '') {
  const data = obj(raw)
  const u = obj(data.usage ?? data.extra_info)
  const a: MediaAmounts = { ...supplied }
  const put = (key: keyof MediaAmounts,v: unknown) => {
    const n = quantity(v)
    if (n !== undefined) a[key] = n
  }
  put('characters',u.usage_characters ?? u.characters)
  put('credits',u.credits)
  put('images',u.image_count)
  if (action === 'transcribe') put('audioSeconds',u.seconds ?? u.duration)
  if (action === 'video_gen') {
    put('seconds',u.duration)
    put('videoTokens',count(u.completion_tokens))
  }
  const inc = obj(u.input_tokens_details ?? u.prompt_tokens_details)
  const out = obj(u.output_tokens_details ?? u.completion_tokens_details)
  const input = count(u.input_tokens ?? u.prompt_tokens)
  const output = count(u.output_tokens ?? u.completion_tokens)
  const hits = obj(inc.cached_tokens_details)
  const reportedCache = inc.cached_tokens === undefined ? u.cached_tokens : inc.cached_tokens
  const conflicting = inc.cached_tokens !== undefined && u.cached_tokens !== undefined && inc.cached_tokens !== u.cached_tokens
  const missingTotal = reportedCache === undefined && Object.values(hits).some(n=>n!==0)
  const cached = conflicting || missingTotal ? NaN : reportedCache === undefined ? 0 : count(reportedCache) ?? NaN
  const total = count(u.total_tokens)
  const directImage = (action==='image_gen' || action==='image_edit') && model.startsWith('gpt-image-')
  const validImage = !directImage || total !== undefined && input !== undefined && output !== undefined &&
    (u.output_tokens_details === undefined || out.text_tokens === 0 && out.image_tokens === output)
  const consistent = validImage && (input === undefined || output === undefined || total === undefined || total === input + output)
  if (input !== undefined && cached <= input) {
    a.input = input - cached
    a.read = cached
    const text = count(inc.text_tokens), image = count(inc.image_tokens), audio = count(inc.audio_tokens)
    const parts = [text,image,audio,count(inc.video_tokens)]
    const buckets = [count(hits.text_tokens),count(hits.image_tokens),count(hits.audio_tokens),count(hits.video_tokens)]
    if (consistent && parts.reduce<number>((n,v)=>n+(v??0),0) === input &&
      buckets.reduce<number>((n,v)=>n+(v??0),0) === cached && buckets.every((v,i)=>(v??0)<=(parts[i]??0))) {
      if (text !== undefined) { a.textRead = buckets[0] ?? 0; a.textIn = text - a.textRead }
      if (image !== undefined) { a.imageRead = buckets[1] ?? 0; a.imageIn = image - a.imageRead }
      if (audio !== undefined) { a.audioRead = buckets[2] ?? 0; a.audioIn = audio - a.audioRead }
      if (parts[3] !== undefined) { a.videoRead = buckets[3] ?? 0; a.videoIn = parts[3] - a.videoRead }
    }
  }
  if (output !== undefined) {
    a.output = output
    if (consistent) {
      for (const kind of ['text','image','audio','video'] as const) put(`${kind}Out`,count(out[kind+'_tokens']))
      if (!Object.keys(out).length) {
        if (action === 'image_gen' || action === 'image_edit') a.imageOut = output
        if (action === 'speech') a.audioOut = output
        if (action === 'transcribe') a.textOut = output
      }
    }
  }
  // DashScope reports aggregate input tokens for the single input modality on these endpoints.
  // 百炼这两个接口的输入只有一种模态，按接口定义使用汇总量。
  if (consistent && cached === 0 && input !== undefined && !Object.keys(inc).length) {
    if (model === 'qwen-audio-3.1-asr-flash' && action === 'transcribe') a.audioIn = input
    if (model === 'qwen-audio-3.1-tts-flash' && action === 'speech') a.textIn = input
  }
  if (output !== undefined && Object.keys(out).length &&
      (a.textOut ?? 0)+(a.imageOut ?? 0)+(a.audioOut ?? 0)+(a.videoOut ?? 0) !== output) {
    delete a.textOut
    delete a.imageOut
    delete a.audioOut
    delete a.videoOut
  }
  if (!consistent || !Number.isFinite(cached) || cached > (input ?? 0)) {
    delete a.input
    delete a.output
  }
  return { amounts:a, totalTokens:total ?? (input !== undefined && output !== undefined ? input+output : undefined) }
}

export function meter(ctx: Context, service: string, provider: string, model: string, action: string, time = Date.now(), exec?: MediaExecution): Capture {
  const id = randomUUID()
  const botKind = exec instanceof PortraitOutput ? exec.botKind : undefined
  return (raw, measure = {}) => {
    try {
      const record = ctx.get?.('openvulcanMediaUsage')
      if (!record) return
      const { task, resume, status = 'completed', amounts, ...options } = measure
      if (service.startsWith('stepfun-plan-') || tokenPlanRegion(service)) options.billing = 'plan'
      record({ provider, model, time, id:task ?? id, resume, ...(botKind && { botKind }),
        detail:{ service, action, status, ...options, ...measurements(raw,action,amounts,model) } })
    } catch { /* Accounting must not invalidate a paid result. 统计异常不影响已付费结果。 */ }
  }
}
