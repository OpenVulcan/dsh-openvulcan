import { imagePixels } from './images.ts'
import { validateWave } from '@deepseek-ai/dsh-experimental-speech-to-text/wave'
import { meter } from './meter.ts'
import { allowsFirstFrame } from './design-video.ts'
import type { Context } from '@deepseek-ai/cordis'
import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { designFailure, designRequest } from './open-design.ts'
import { audioAnswer, audioTemplate } from './design-audio.ts'
import { imageRule, referenceLimit, uploadReference } from './design-images.ts'
import { rhythmVideoReady } from './tokenrhythm.ts'
import { extname } from 'node:path'
import { matchesAudio, matchesMp4 } from './input.ts'
import { object } from '../provider-chatgpt/protocol.ts'
import { fileTypes, type FileType, type Rule } from './manifest.ts'
import { boundedBody, downloadMedia, inputLimit, jsonLimit, resourceLimit } from './minimax.ts'
import { imageFiles, PortraitOutput, type MediaExecution } from './access.ts'
import { stepCharacters, stepSpeechUnits, asrPath, transcript } from './stepfun.ts'
import { apiKey, type Resolved } from './local.ts'
import { qwenCharacters, qwenBase } from './qwen.ts'

type Params = Record<string, unknown>
function read(value: unknown, path?: string): unknown {
  if (!path) return value
  for (const key of path.split('.')) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) throw new Error('Missing media response field.')
    value = (value as Params)[key]
  }
  return value
}

function render(value: unknown, vars: Map<string, unknown>): unknown {
  if (typeof value === 'string' && value.startsWith('$')) return vars.get(value)
  if (Array.isArray(value)) return value.map(v => render(v, vars))
  if (object(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, render(v, vars)]))
  return value
}

function fileName(path: unknown, format: FileType) {
  if (typeof path !== 'string' || path.length > 1024 || /[\x00-\x1f]/.test(path)
    || extname(path).toLowerCase().replace('.jpeg', '.jpg') !== '.' + format) {
    throw new Error('Use a relative .' + format + ' filename.')
  }
  return path
}

export function matchesMedia(data: Buffer, format: FileType) {
  const at = (value: string, offset = 0) => data.toString('latin1', offset, offset + value.length) === value
  switch (format) {
    case 'glb': return data.length >= 20 && at('glTF') && data.readUInt32LE(4) === 2 &&
      data.readUInt32LE(8) === data.length && at('JSON', 16)
    case 'png': return at('\x89PNG\r\n\x1a\n')
    case 'jpg': return at('\xff\xd8\xff')
    case 'webp': return at('RIFF') && at('WEBP', 8)
    case 'mp3':
    case 'wav': return matchesAudio(data, format)
    case 'mp4': return matchesMp4(data)
    case 'webm': return at('\x1aE\xdf\xa3')
  }
}

function variables(rule: Rule, params: Params, acceptsReference = false) {
  const options = params.options === undefined ? {} : params.options
  const prompt = JSON.stringify(rule.body).includes('"$prompt"')
  if (Object.keys(params).some(k => !['id', 'file', 'output', 'prompt', 'options'].includes(k))
    || !object(options) || Object.keys(options).some(k => !Object.hasOwn(rule.options ?? {}, k))
    || (prompt ? typeof params.prompt !== 'string' || !params.prompt.trim() || params.prompt.length > 32000 : params.prompt !== undefined)
    || (!rule.file && !acceptsReference && params.file !== undefined) || (!rule.result.format && params.output !== undefined)) {
    throw new Error('Invalid media arguments. Read media_run help.')
  }
  const vars = new Map<string, unknown>([['$model', rule.model], ['$prompt', params.prompt]])
  for (const [key, choices] of Object.entries(rule.options ?? {})) {
    const value = Object.hasOwn(options, key) ? options[key] : choices[0]
    if (!choices.some(v => v === value)) throw new Error('Unsupported media option: ' + key)
    vars.set('$option.' + key, value)
  }
  return vars
}

export async function dispatch(ctx: Context, resolved: Resolved, params: Params, exec: MediaExecution,
  check: () => void) {
  const { account, designImage, designAudio, designVideo: video } = resolved
  if (!account || (exec instanceof PortraitOutput
    ? resolved.rule.action !== 'image_gen' || resolved.rule.file || params.file !== undefined || params.task_id !== undefined
    : !exec.agent || exec.host !== undefined)) throw new Error('Select an active local media account.')
  const edit = !!designImage && params.file !== undefined
  const firstFrame = allowsFirstFrame(resolved.design, video) && params.file !== undefined
  if (firstFrame && object(params.options) && params.options.ratio !== undefined) {
    throw new Error('Omit ratio when using a first frame.')
  }
  let rule = designImage ? imageRule(resolved.rule, designImage, edit, params.output, params.options) : resolved.rule
  if (designAudio) {
    const format = resolved.designFormats?.find(f => typeof params.file === 'string' && extname(params.file).toLowerCase() === '.' + f)
    if (!format) throw new Error('Use a relative filename in a supported audio format: ' + resolved.designFormats?.join(', '))
    rule = { ...rule, ...audioTemplate(designAudio, rule.model, format) }
  }
  const cloudTask = !!resolved.design && rule.poll?.job === 'task_id'
  const resume = cloudTask && params.task_id !== undefined
  if (resume && (typeof params.task_id !== 'string' || Object.keys(params).some(k => !['id','task_id','output'].includes(k)))) {
    throw new Error('Resume with id, task_id and output only.')
  }
  const vars = resume ? new Map<string, unknown>() : variables(rule, params, edit || firstFrame)
  const origin = resolved.dashScope ? qwenBase(account) : account.origin + account.basePath
  if (!origin) throw new Error('DashScope media service unavailable.')
  if (resolved.dashScope && rule.action === 'speech' && String(params.prompt).length > qwenCharacters) {
    throw new Error('DashScope text exceeds ' + qwenCharacters + ' characters.')
  }
  if (resolved.stepAudio && rule.action === 'speech' && String(params.prompt).length > stepCharacters) {
    throw new Error('StepAudio text exceeds ' + stepCharacters + ' characters.')
  }
  const output = rule.result.format && fileName(params.output, rule.result.format)
  const files = (output || rule.file) ? await imageFiles(ctx, exec, output) : undefined
  let reference: { bytes: Buffer; mime: string } | undefined
  if (edit || firstFrame) {
    const format = (['png','jpg','webp'] as const).find(f =>
      typeof params.file === 'string' && extname(params.file).toLowerCase().replace('.jpeg', '.jpg') === '.' + f)
    if (!format) throw new Error('Use a PNG, JPEG or WebP image reference.')
    if (firstFrame && format === 'webp') throw new Error('Use a PNG or JPEG first frame.')
    const bytes = Buffer.from(await files!.read(fileName(params.file, format), referenceLimit))
    if (!matchesMedia(bytes, format)) throw new Error('Invalid image reference format.')
    reference = { bytes, mime: fileTypes[format] }
  }
  let audioSeconds: number | undefined
  if (rule.file) {
    const { format, encoding } = rule.file
    const bytes = Buffer.from(await files!.read(fileName(params.file, format), inputLimit))
    if (!matchesMedia(bytes, format)) throw new Error('Input does not match the declared media format.')
    if (format === 'wav' && rule.action === 'transcribe') {
      try { audioSeconds = validateWave(bytes,Infinity) } catch { /* Other WAV encodings need reported usage. 其他编码依赖接口用量。 */ }
    }
    const type = fileTypes[format]
    vars.set('$file', encoding === 'binary' ? new Blob([bytes], { type }) :
      (encoding === 'data-url' ? 'data:' + type + ';base64,' : '') + bytes.toString('base64'))
  }
  const fields = render(rule.body, vars) as Params
  check()
  const openDesign = !!(resolved.design || designAudio || resolved.designVideoRead)
  const { base, key } = openDesign
    ? await designRequest(ctx, account, rule, designImage ?? video) : { base: origin, key: await apiKey(ctx, account) }
  const designVideo = resolved.design && rule.action === 'video_gen'
  const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(cloudTask && designVideo ? 1_200_000 : 300_000)])
  async function request(path: string, payload?: FormData | string, content = false) {
    const headers: Record<string, string> = rule.auth === 'bearer' ? { Authorization: 'Bearer ' + key } : { [rule.auth]: key }
    const sse = resolved.stepAudio && path === asrPath
    if (sse) headers.Accept = 'text/event-stream'
    if (resolved.dashScope && payload && rule.poll) headers['X-DashScope-Async'] = 'enable'
    if (resolved.dashScope && (rule.action === 'transcribe' || rule.action === 'audio_read')) headers['X-DashScope-SSE'] = 'disable'
    if (payload && ((resolved.rhythmVideo && rule.model !== 'wan3.0-video') || cloudTask)) {
      headers['Idempotency-Key'] = randomUUID()
    }
    if (typeof payload === 'string') headers['Content-Type'] = 'application/json'
    check()
    const response = await fetch(base + path, {
      method: payload ? 'POST' : 'GET', body: payload, headers, redirect: content ? 'manual' : 'error', signal,
    }).catch(() => { throw new Error('Media request interrupted. Check the provider before retrying.') })
    if (sse) return transcript(response)
    // Only the fixed task endpoint receives the bearer token. Follow CDN redirects without credentials.
    // 凭据仅发送到固定的任务地址，跳转到 CDN 时不携带凭据。
    if (content && [301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel()
      return downloadMedia(response.headers.get('location'), signal)
    }
    if (openDesign && !response.ok) {
      return designFailure(response, content ? 'download' : payload ? 'submission' : 'polling')
    }
    const binary = content || (!designVideo && rule.result.type === 'binary')
    const data = await boundedBody(response, binary ? resourceLimit : jsonLimit)
    if (binary) return data
    try { return JSON.parse(data.toString('utf8')) as unknown }
    catch { throw new Error('Invalid media JSON response.') }
  }
  async function submit() {
    if (reference) {
      const asset = await uploadReference(request, reference.bytes, reference.mime, signal, check)
      if (firstFrame) delete fields.ratio
      fields.images = [firstFrame ? { asset_id: asset, role: 'first_frame' } : asset]
    }
    if (rule.protocol === 'json') return request(rule.path, JSON.stringify(fields))
    const body = new FormData()
    for (const [key, value] of Object.entries(fields)) {
      if (value instanceof Blob) body.append(key, value, 'input.' + rule.file!.format)
      else body.append(key, String(value))
    }
    return request(rule.path, body)
  }
  const capture = meter(ctx,account.provider,account.account,rule.model,rule.action,undefined,exec)
  const resolution = vars.get('$option.resolution')
  const duration = vars.get('$option.duration')
  const size = vars.get('$option.size')
  const shape = typeof size === 'string' && /^\d{2,5}[*x]\d{2,5}$/.test(size) ? size.split(/[*x]/).map(Number) : undefined
  const pixels = shape && shape[0]! * shape[1]!
  const measurePixels = designImage && rule.result.type === 'url' && rule.result.format &&
    ['seedream-5.0-pro','seedream-5.5'].includes(rule.model)
  const noVideo = rule.action === 'video_gen' && (resolved.dashScope || designVideo || resolved.rhythmVideo)
  const dims = resume ? {} : {
    ...(typeof resolution === 'string' && /^[0-9.]{1,5}[pk]$/i.test(resolution)
      ? { resolution:resolution.toLowerCase() } : resolved.dashScope && pixels && pixels <= 1024**2 ? { resolution:'1k' } : {}),
    ...(pixels && { pixels }),
    ...(noVideo && { videoInput:false }),
    ...(designVideo && rule.model === 'wan-2.7' && { mode:firstFrame?'i2v':'t2v' }),
    // This route submits a single job. Polling does not select the discounted Batch API.
    // 单次任务需要轮询，但不使用批量接口。
    ...(designVideo && rule.model === 'magi-2' && { mode:'realtime' }),
    ...(designImage && rule.model === 'seedream-5.0-pro' && { layers:false }),
    ...(rule.action === 'music_gen' && resolved.dashScope && { reference:false }),
    amounts:{
      ...(audioSeconds !== undefined && { audioSeconds }),
      ...(resolved.stepAudio && rule.action === 'speech' && typeof params.prompt === 'string' && stepSpeechUnits(rule.model,params.prompt)),
      ...(typeof duration === 'number' && { seconds:duration }),
      ...(noVideo && { inputSeconds:0 }),
      ...(rule.action === 'image_gen' && { images:1, inputImages:edit || rule.file ? 1 : 0 }),
      ...(rule.action === 'music_gen' && { tracks:1 }),
    },
  }
  let response: unknown = resume ? { task_id: params.task_id } : await submit().catch(error=>{
    capture(undefined,{ ...dims,status:'interrupted' })
    throw error
  })
  let job: string | undefined
  let measured = false
  function complete(actualPixels?:number) {
    if (!measured) capture(response,{ ...dims,task:job,resume,...(actualPixels && { pixels:actualPixels }) })
    measured = true
  }
  const poll = rule.poll
  let task: string | undefined
  function interrupted(error: unknown): never {
    if (!measured) capture(undefined,{ ...dims,task:job,resume,status:'interrupted' })
    if (!task) throw error
    throw new Error('OpenDesign task interrupted. Resume with task_id ' + task + '. Do not resubmit. ' +
      (error instanceof Error ? error.message : ''))
  }
  if (poll || resolved.rhythmVideo) {
    const id = read(response, poll ? poll.job : 'id')
    if (!(typeof id === 'string' || Number.isSafeInteger(id)) || !/^[a-z0-9_-]{1,180}$/i.test(String(id))) {
      capture(response,{ ...dims,status:'interrupted' })
      throw new Error('Invalid media job identifier.')
    }
    job = String(id)
    if (!resume) capture(response,{ ...dims,task:job,status:'submitted' })
    if (cloudTask) task = job
    const path = (poll ? poll.path : 'videos/{id}').replace('{id}', String(id))
    for (let first = true;; first = false) {
      try {
        if (!resume || !first) await wait(2000, undefined, { signal })
        response = await request(path)
      } catch (error) { interrupted(error) }
      if (resume && (!object(response) || response.model !== rule.model)) throw new Error('OpenDesign task model mismatch.')
      if (!poll) {
        try { if (rhythmVideoReady(response)) break }
        catch (error) {
          capture(response,{ ...dims,task:job,status:'failed' })
          throw error
        }
        continue
      }
      const state = read(response, poll.state)
      if (state === poll.done) {
        if (!measurePixels) complete()
        if (designVideo) response = await request(path + '/content', undefined, true).catch(interrupted)
        break
      }
      if (typeof state !== 'string' || poll.failed.includes(state)) {
        capture(response,{ ...dims,task:job,resume,status:'failed' })
        throw new Error('Media job failed.')
      }
    }
  }
  let value: unknown
  try {
    value = designAudio ? audioAnswer(designAudio, response) : read(response, rule.result.field)
    if (value == null || (rule.result.type === 'text' && typeof value !== 'string')) throw new Error('Invalid media result.')
    if (!measurePixels) complete()
  } catch (error) {
    if (measurePixels && poll) complete()
    if (!measured) capture(response,{ ...dims,task:job,resume,status:'interrupted' })
    throw error
  }
  if (!measurePixels) check()
  const meta = { id: rule.id, model: rule.model, account: account.account, estimated_usd: rule.usdPerCall ?? null,
    ...(task && { task_id: task }) }
  if (rule.result.format) {
    let bytes: Buffer
    if (measurePixels) {
      // An output profile is not a pixel count. Charge a completed task even if local delivery fails.
      // 分辨率档位不能代替实际像素。下载失败时仍保留云端已完成的任务。
      try {
        check()
        bytes = await downloadMedia(value,signal)
        complete(await imagePixels(bytes,rule.result.format).catch(()=>undefined))
      } catch (error) {
        complete()
        interrupted(error)
      }
    } else if (rule.result.type === 'url') bytes = await downloadMedia(value, signal).catch(interrupted)
    else if (Buffer.isBuffer(value)) bytes = value
    else {
      if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('Invalid base64 media.')
      bytes = Buffer.from(value, 'base64')
    }
    if (!matchesMedia(bytes, rule.result.format)) throw new Error('Unexpected media output format.')
    check()
    await files!.write(bytes).catch(interrupted)
    return { ...meta, output, bytes: bytes.length }
  }
  if (JSON.stringify(value).length > 65536 || JSON.stringify(value).includes(key)) throw new Error('Invalid media result.')
  return { ...meta, result: value }
}
