import type { Context } from '@deepseek-ai/cordis'
import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { designFailure, designRequest } from './open-design.ts'
import { rhythmVideoReady } from './tokenrhythm.ts'
import { extname } from 'node:path'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { object } from '../provider-chatgpt/protocol.ts'
import { fileTypes, type FileType, type Rule } from './manifest.ts'
import { boundedBody, downloadMedia, inputLimit, jsonLimit, resourceLimit } from './minimax.ts'
import { imageFiles } from './access.ts'
import { stepCharacters, asrPath, transcript } from './stepfun.ts'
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
    case 'mp3': return at('ID3') || (data[0] === 255 && (data[1]! & 224) === 224)
    case 'wav': return at('RIFF') && at('WAVE', 8)
    case 'mp4': return at('ftyp', 4)
    case 'webm': return at('\x1aE\xdf\xa3')
  }
}

function variables(rule: Rule, params: Params) {
  const options = params.options === undefined ? {} : params.options
  const prompt = JSON.stringify(rule.body).includes('"$prompt"')
  if (Object.keys(params).some(k => !['id', 'file', 'output', 'prompt', 'options'].includes(k))
    || !object(options) || Object.keys(options).some(k => !Object.hasOwn(rule.options ?? {}, k))
    || (prompt ? typeof params.prompt !== 'string' || !params.prompt.trim() || params.prompt.length > 32000 : params.prompt !== undefined)
    || (!rule.file && params.file !== undefined) || (!rule.result.format && params.output !== undefined)) {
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

export async function dispatch(ctx: Context, resolved: Resolved, params: Params, exec: ToolRunContext,
  check: () => void) {
  const { account, rule } = resolved
  if (!account || !exec.agent || exec.host !== undefined) throw new Error('Select an active local media account.')
  const vars = variables(rule, params)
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
  if (rule.file) {
    const { format, encoding } = rule.file
    const bytes = Buffer.from(await files!.read(fileName(params.file, format), inputLimit))
    if (!matchesMedia(bytes, format)) throw new Error('Input does not match the declared media format.')
    const type = fileTypes[format]
    vars.set('$file', encoding === 'binary' ? new Blob([bytes], { type }) :
      (encoding === 'data-url' ? 'data:' + type + ';base64,' : '') + bytes.toString('base64'))
  }
  const fields = render(rule.body, vars) as Params
  let body: FormData | string
  if (rule.protocol === 'json') body = JSON.stringify(fields)
  else {
    body = new FormData()
    for (const [key, value] of Object.entries(fields)) {
      if (value instanceof Blob) body.append(key, value, 'input.' + rule.file!.format)
      else body.append(key, String(value))
    }
  }
  check()
  const { base, key } = resolved.design ? await designRequest(ctx, account, rule) : { base: origin, key: await apiKey(ctx, account) }
  const designVideo = resolved.design && rule.action === 'video_gen'
  const signal = AbortSignal.any([exec.signal, AbortSignal.timeout(300_000)])
  async function request(path: string, payload?: FormData | string, content = false) {
    const headers: Record<string, string> = rule.auth === 'bearer' ? { Authorization: 'Bearer ' + key } : { [rule.auth]: key }
    const sse = resolved.stepAudio && path === asrPath
    if (sse) headers.Accept = 'text/event-stream'
    if (resolved.dashScope && payload && rule.poll) headers['X-DashScope-Async'] = 'enable'
    if (resolved.dashScope && (rule.action === 'transcribe' || rule.action === 'audio_read')) headers['X-DashScope-SSE'] = 'disable'
    if (payload && ((resolved.rhythmVideo && rule.model !== 'wan3.0-video') || (designVideo && rule.model === 'magi-2'))) {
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
    if (resolved.design && !response.ok) {
      return designFailure(response, content ? 'download' : payload ? 'submission' : 'polling')
    }
    const binary = content || (!designVideo && rule.result.type === 'binary')
    const data = await boundedBody(response, binary ? resourceLimit : jsonLimit)
    if (binary) return data
    try { return JSON.parse(data.toString('utf8')) as unknown }
    catch { throw new Error('Invalid media JSON response.') }
  }
  let response = await request(rule.path, body)
  const poll = rule.poll
  if (poll || resolved.rhythmVideo) {
    const id = read(response, poll ? poll.job : 'id')
    if (!(typeof id === 'string' || Number.isSafeInteger(id)) || !/^[a-z0-9_-]{1,180}$/i.test(String(id))) {
      throw new Error('Invalid media job identifier.')
    }
    const path = (poll ? poll.path : 'videos/{id}').replace('{id}', String(id))
    for (;;) {
      await wait(2000, undefined, { signal })
      response = await request(path)
      if (!poll) {
        if (rhythmVideoReady(response)) break
        continue
      }
      const state = read(response, poll.state)
      if (state === poll.done) {
        if (designVideo) response = await request(path + '/content', undefined, true)
        break
      }
      if (typeof state !== 'string' || poll.failed.includes(state)) throw new Error('Media job failed.')
    }
  }
  check()
  const meta = { id: rule.id, model: rule.model, account: account.account, estimated_usd: rule.usdPerCall ?? null }
  const value = read(response, rule.result.field)
  if (rule.result.format) {
    let bytes: Buffer
    if (rule.result.type === 'url') bytes = await downloadMedia(value, signal)
    else if (Buffer.isBuffer(value)) bytes = value
    else {
      if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('Invalid base64 media.')
      bytes = Buffer.from(value, 'base64')
    }
    if (!matchesMedia(bytes, rule.result.format)) throw new Error('Unexpected media output format.')
    check()
    await files!.write(bytes)
    return { ...meta, output, bytes: bytes.length }
  }
  if (value === null || (rule.result.type === 'text' && typeof value !== 'string') ||
    JSON.stringify(value).length > 65536 || JSON.stringify(value).includes(key)) throw new Error('Invalid media result.')
  return { ...meta, result: value }
}
