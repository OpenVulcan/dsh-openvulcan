import { recordedTier } from '../usage/service-tier.ts'
import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage, type ImageBlock, type LlmCallConfig } from '@deepseek-ai/dsh-llm'
import { needsImage, validPreferences, type Round, type Answer, type Challenge, type Failure, type Preferences, type Progress, type Sample, type Target } from './contracts.ts'
import { reportedUsage } from './metrics.ts'
import type { Engine } from './engine.ts'

type Runtime = Pick<Context['llm'], 'listModels' | 'prepareCall'> & {
  inputs?: () => Promise<(readonly [string, readonly string[]])[]>
  attachments?: Pick<Context['attachments'], 'admitPromptContent'>
}
type Quote = ReturnType<typeof import('../usage/prices.ts').quoteModel>
export type DetectionRecorder = (id: string, time: number, target: Target, sample: Sample, quote?: Quote) => void
type UsageMeter = { id: string; current(): DetectionRecorder | undefined; pricing?: () => Promise<Quote | undefined> }
const json = (body: object, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
const maxReply = 32_768
const lease = 60_000

// The host's model listing has no AbortSignal. A stalled provider must not lock the entire component.
// 宿主的模型清单接口没有取消参数。单个供应商卡住时也要释放检测任务。
function interruptible<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    if (signal.aborted) abort()
  })
}

async function sampleReply(llm: Runtime, engine: Engine, target: Target, question: Challenge, sample: Sample,
  started: number, stop: AbortSignal, image?: ImageBlock) {
  const { provider, model, effort } = target
  const call = await interruptible(llm.prepareCall({ provider, model,
    reasoningEffort: effort as LlmCallConfig['reasoningEffort'] }, stop), stop)
  stop.throwIfAborted()
  if (image && call.inputModalities && !call.inputModalities.includes('image')) throw new Error('Image input unavailable')
  const message = createUserMessage({ source: { kind: 'user' }, content: image
    ? [image, { type: 'text', text: question.image!.text }]
    : [{ type: 'text', text: question.prompt }] })
  let text = ''
  let complete = false
  let measured = -Infinity
  let reasoningChars = 0
  const measure = () => {
    sample.received = Math.min(question.expected_count, engine.countNumbers(text))
    // Numeric lists commonly tokenize as short digit runs plus separators. Never bill this estimate.
    // 数字列表以短数字串和分隔符近似估算，绝不计入实际消耗。
    sample.estimated = (text.match(/\d{1,3}|[\p{L}]{1,4}|[^\p{L}\d]/gu)?.length ?? 0) + Math.ceil(reasoningChars / 4)
  }
  const collect = async () => {
    for await (const event of call.stream({ ...call.config, messages: [message], signal: stop })) {
      stop.throwIfAborted()
      if (event.type === 'text-delta' || event.type === 'reasoning-delta') {
        if (!event.text) continue
        const now = performance.now()
        sample.firstMs ??= now - started
        sample.state = 'streaming'
        if (event.type === 'text-delta') text += event.text
        else reasoningChars += event.text.length
        if (text.length > maxReply) throw new Error('Oversized detection output')
        if (now - measured >= 125) { measure(); measured = now }
      }
      if (event.type === 'usage') {
        // DSH can synthesize an all-zero usage event when the upstream omitted accounting.
        // 宿主在上游未返回用量时可能补全零事件，不能用它覆盖估算或有效用量。
        const usage = reportedUsage(event.usage)
        if (usage?.totalTokens) {
          sample.usage = usage
          sample.serviceTier = recordedTier(event.usage)
        }
      }
      if (event.type === 'finish') complete = event.reason.kind === 'stop'
    }
  }
  try {
    await interruptible(collect(), stop)
    stop.throwIfAborted()
    if (!complete || !text.trim()) throw new Error('Incomplete detection reply')
    return { expected_count: question.expected_count, text }
  } finally {
    if (text || reasoningChars) measure()
  }
}

export async function runDetection(llm: Runtime, engine: Engine, target: Target, prefs: Preferences,
  progress: Progress, signal: AbortSignal, started = performance.now(), meter?: UsageMeter) {
  let failure: Failure = 'unavailable'
  const deadline = () => AbortSignal.any([signal, AbortSignal.timeout(prefs.timeout * 1000)])
  async function admit() {
    failure = 'unavailable'
    if (progress.phase === 'loading') progress.preparing = 'verifyModel'
    signal.throwIfAborted()
    const stop = deadline()
    const listed = (await interruptible(llm.listModels(target.provider), stop)).find(m => m.id === target.model)
    stop.throwIfAborted()
    if (!listed || listed.inputModalities && !listed.inputModalities.includes('text')) throw new Error('Unavailable model')
    if (needsImage(prefs.mode) && !listed.inputModalities?.includes('image')) {
      failure = 'noVision'
      throw new Error('Image input unavailable')
    }
  }
  let quote: Quote | undefined
  let images: ImageBlock[] = []
  async function sampleGroup(questions: Challenge[], round: Round, image: boolean) {
    failure = 'unavailable'
    round.phase = progress.phase = 'sampling'
    const rows: Sample[] = questions.map(q => ({ expected: q.expected_count, received: 0, state: 'pending' }))
    round.samples = rows
    const run = async (index: number) => {
      const row = rows[index]!
      const record = meter?.current()
      const time = Date.now()
      const now = performance.now()
      const stop = deadline()
      row.state = 'waiting'
      row.offsetMs = now - started
      try {
        const answer = await sampleReply(llm, engine, target, questions[index]!, row, now, stop, image ? images[index] : undefined)
        row.state = 'done'
        round.completed++
        if (round !== progress) progress.completed++
        return answer
      } catch {
        row.state = signal.aborted ? 'cancelled' : stop.aborted ? 'timedOut' : 'failed'
      } finally {
        row.elapsedMs = performance.now() - now
        // Settle the last reported usage once, only if the same collector stayed active.
        // 仅当同一统计实例持续启用时结算最后一次上报，评分和轮询不参与记账。
        if (row.usage && record && meter && meter.current() === record) {
          record(meter.id + '/' + (image ? 'image/' : 'text/') + index, time, target, row, quote)
        }
      }
    }
    const answers: Answer[] = []
    if (prefs.parallel !== false) {
      const replies = await Promise.all(questions.map((_, i) => run(i)))
      for (const answer of replies) if (answer) answers.push(answer)
    } else {
      for (let i = 0; i < questions.length; i++) {
        if (i) await admit()
        const answer = await run(i)
        if (!answer) break
        answers.push(answer)
      }
    }
    signal.throwIfAborted()
    if (!answers.length) {
      round.error = rows.some(row => row.state === 'timedOut') ? 'timedOut' : 'failed'
      return
    }
    failure = 'dataFailed'
    round.phase = progress.phase = 'scoring'
    const result = await engine.score(answers, signal)
    signal.throwIfAborted()
    round.result = result
  }
  let current: Round = progress
  try {
    await admit()
    failure = 'dataFailed'
    progress.preparing = 'loading'
    const { questions, builtAt } = await engine.load(prefs, signal, stage => {
      progress.preparing = stage
      if (stage === 'rendering') failure = 'renderFailed'
    })
    if (questions.length !== prefs.count) throw new Error('Invalid sample count')
    if (needsImage(prefs.mode)) {
      failure = 'renderFailed'
      progress.preparing = 'rendering'
      const { attachments } = llm
      if (!attachments) throw new Error('Attachments unavailable')
      const uploads = questions.map(({ image, prompt }) => {
        if (!image?.png || !image.text || image.text.includes(prompt)) throw new Error('Missing image prompt')
        return { type: 'image' as const, mediaType: 'image/png' as const, data: image.png }
      })
      const parts = await interruptible(attachments.admitPromptContent(uploads), deadline())
      if (parts.length !== uploads.length) throw new Error('Image admission failed')
      images = questions.map((_, i) => {
        const part = parts[i]
        if (part?.type !== 'image' || !part.attachment) throw new Error('Missing image attachment')
        return part
      })
    }
    progress.builtAt = builtAt
    if (meter?.current() && meter.pricing) quote = await interruptible(meter.pricing(), deadline()).catch(() => undefined)
    await admit()
    delete progress.preparing
    if (prefs.mode !== 'compare') {
      await sampleGroup(questions, progress, prefs.mode === 'image')
    } else {
      // One bank and one challenge set. Score separate groups and never double the concurrency.
      // 两组复用同一参考库和题目，独立评分，并发上限维持不变。
      progress.comparison = { text: { phase: 'pending', completed: 0 }, image: { phase: 'pending', completed: 0 } }
      for (const kind of ['text', 'image'] as const) {
        current = progress.comparison[kind]
        const begin = performance.now()
        current.offsetMs = begin - started
        try {
          if (kind === 'image') await admit()
          await sampleGroup(questions, current, kind === 'image')
        } finally {
          current.elapsedMs = performance.now() - begin
          current.phase = 'done'
        }
        if (current.error) { progress.error = current.error; break }
      }
    }
  } catch (err) {
    progress.error = signal.aborted ? 'cancelled' : err instanceof DOMException && err.name === 'TimeoutError' ? 'timedOut' : failure
    current.error = progress.error
  } finally {
    delete progress.preparing
    for (const round of progress.comparison ? Object.values(progress.comparison) : [progress]) {
      if (round.phase === 'pending') round.phase = 'skipped'
      for (const row of round.samples ?? []) if (row.state === 'pending') row.state = 'skipped'
    }
    engine.release?.()
    progress.elapsedMs = performance.now() - started
    progress.phase = 'done'
  }
}

interface Job {
  started: number
  done?: Promise<void>
  id: string
  stop: AbortController
  progress: Progress
  timer?: ReturnType<typeof setTimeout>
}

// Only the initiating page gets the opaque polling handle. Do not retain raw replies.
// 仅发起页持有查询标识。用户离开后停止后续请求，结果不保留原文。
export function detectionHandler(llm: Runtime, engine: Engine, recorder?: UsageMeter['current'], pricing?: UsageMeter['pricing']) {
  const jobs = new Map<string, Job>()
  let active: Job | undefined
  let disposed = false
  function renew(job: Job) {
    clearTimeout(job.timer)
    job.timer = setTimeout(() => {
      job.stop.abort()
      jobs.delete(job.id)
    }, lease)
    job.timer.unref()
  }
  return {
    dispose() {
      disposed = true
      for (const job of jobs.values()) {
        clearTimeout(job.timer)
        job.stop.abort()
      }
      jobs.clear()
      active = undefined
      engine.dispose()
    },
    async fetch(request: Request) {
      if (request.method !== 'POST' || request.headers.get('x-openvulcan') !== '1') return new Response(null, { status: 403 })
      const input = await request.json().catch(() => null)
      if (disposed) return json({ error: 'unavailable' }, 503)
      if (input?.action === 'inputs' && llm.inputs) return json(await llm.inputs())
      if (input?.action === 'cache') return json({ bytes: await engine.cacheSize?.() })
      if (input?.action === 'start') {
        const { provider, model, effort, settings } = input
        if (input.confirmed !== true || !validPreferences(settings) ||
          ![provider, model].every(v => typeof v === 'string' && v.trim() && v.length <= 512) ||
          effort !== undefined && (typeof effort !== 'string' || !effort || effort.length > 128)) {
          return new Response(null, { status: 400 })
        }
        if (active && active.progress.phase !== 'done') return json({ error: 'busy' }, 409)
        const job: Job = { id: randomUUID(), started: performance.now(), stop: new AbortController(), progress: { completed: 0, phase: 'loading' } }
        active = job
        jobs.set(job.id, job)
        renew(job)
        const meter = recorder && { id: job.id, current: recorder, pricing }
        job.done = runDetection(llm, engine, { provider, model, effort }, settings, job.progress, job.stop.signal, job.started, meter)
          .finally(() => { if (active === job) active = undefined })
        return json({ id: job.id })
      }
      const job = jobs.get(input?.id)
      if (!job) return json({ error: 'unavailable' }, 404)
      if (input.action === 'cancel') {
        job.stop.abort()
        await job.done
      }
      else if (input.action !== 'status') return new Response(null, { status: 400 })
      if (job.progress.phase !== 'done') renew(job)
      return json({ ...job.progress, elapsedMs: job.progress.elapsedMs ?? performance.now() - job.started })
    },
  }
}
