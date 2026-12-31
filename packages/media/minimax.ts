import { meter } from './meter.ts'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { get } from 'node:https'
import { extname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, credentialRef, normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import { prepareImageFile } from '@deepseek-ai/dsh-attachment-local'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { miniMaxOrigins as origins, miniMaxGrant, miniMaxToken, isMiniMax } from '../accounts/minimax.ts'
import { sources } from '../accounts/native.ts'
import { accountRecords, isolated } from '../accounts/store.ts'
import type { Visibility } from '../core/catalog.ts'
import type { Catalog, MediaEntry, Provider } from '../model-catalog/runtime.ts'
import type { Extension } from '../toolbox/index.ts'
import { object } from '../provider-chatgpt/protocol.ts'
import { inputLimit } from './input.ts'
import { imageFiles, mediaAccountChoice, mediaAccountEnabled, preferredMedia } from './access.ts'

export type MiniMaxProvider = keyof typeof origins
export type MiniMaxAction = 'image_gen' | 'video_gen' | 'speech' | 'vision' | 'search' | 'transcribe'
export interface MediaSpec {
  id: string
  name: string
  action: MediaEntry['models'][number]['action']
  billing: MediaEntry['models'][number]['billing']
}
type MediaCatalog = Pick<Catalog, 'provider'>
type Params = Record<string, unknown>
export type MiniMaxAuth = { billing?: 'plan' | 'api'; providerId: MiniMaxProvider; account: string; origin: string; key: string }
export { inputLimit }
export const jsonLimit = 24 * 1024 ** 2
export const resourceLimit = 128 * 1024 ** 2

export const mediaKey = (provider: string, model: { id: string; action: import('./manifest.ts').Operation }) =>
  provider + '/media/' + model.action + '/' + model.id
export function mediaSpecs(
  provider: Provider | undefined,
  providerId: string,
  flags: Visibility | 'manage',
  action?: MiniMaxAction
) {
  return (
    (provider?.provider === 'minimax' || provider?.provider === 'openai' ? provider.media : undefined)
      ?.filter((entry) => entry.providerId === providerId)
      .flatMap((entry) => entry.models)
      .filter(
        (model) =>
          (!action || model.action === action) && (flags === 'manage' || flags[mediaKey(providerId, model)] === true)
      ) ?? []
  )
}

type MediaIndex = import('./local.ts').MediaIndex

function route(ctx: Context, providerId: string, index?: MediaIndex) {
  if (!Object.hasOwn(origins, providerId)) throw new Error('Unknown MiniMax region.')
  const source = (index?.all ?? sources(ctx)).find(source => !source.managed && source.id === providerId)
  const origin = origins[providerId as MiniMaxProvider]
  if (
    !source ||
    source.endpoint !== origin ||
    source.config.api ||
    (source.config.baseURL && source.config.baseURL !== origin + '/anthropic') ||
    Object.keys(source.config.headers ?? {}).length
  ) {
    throw new Error('An official MiniMax profile without custom headers is required.')
  }
  return source
}

function planTool(action?: MiniMaxAction) {
  return action === 'search' || action === 'vision'
}

function isPlanKey(key: unknown) {
  return typeof key === 'string' && key.startsWith('sk-cp-')
}

// Legacy Token Plan includes the standard 2.3 model only, subject to the account's quota.
// 老 Token Plan 仅开放标准版海螺 2.3，实际权限、额度由账号决定。
function planVideo(action?: MiniMaxAction, model?: string) {
  return action === 'video_gen' && model === 'MiniMax-Hailuo-2.3'
}

function eligibleKey(key: unknown, action?: MiniMaxAction, model?: string) {
  if (planTool(action)) return isPlanKey(key)
  return action !== 'video_gen' || !isPlanKey(key) || planVideo(action, model)
}

async function originalKey(ctx: Context, source: ReturnType<typeof route>) {
  const record = source.reference ? undefined : await ctx.credentials.readRecord(credentialKey('llm-pi-ai', source.id))
  const reference = source.reference ?? source.environment
  return record
    ? record.kind === 'api-key'
      ? record.key
      : undefined
    : reference
      ? (await ctx.credentials.resolve(credentialRef(reference)))?.value
      : undefined
}

export async function miniMaxSubscription(ctx: Context, providerId: string, account: string) {
  const source = sources(ctx).find(s => s.id === providerId && s.deviceLogin)
  if (!source) return false
  if (account === providerId) return isPlanKey(await originalKey(ctx, source))
  const { rows } = await accountRecords(ctx.credentials, [source])
  const row = rows.find(r => r.id === account && r.provider === providerId && r.binding === source.binding)
  if (!row) return false
  const auth = await isolated(ctx.credentials, row).read(row.id)
  return miniMaxGrant(auth, providerId) || (auth?.type === 'api_key' && isPlanKey(auth.key))
}

type MediaAccount = { account: string; label: string; billing?: 'plan' | 'api' }

export async function miniMaxAvailableAccounts(ctx: Context, providerId: string, action?: MiniMaxAction, model?: string,
  index?: MediaIndex) {
  const source = route(ctx, providerId, index)
  const result: MediaAccount[] = []
  const add = (account: string, label: string, plan: boolean) => {
    result.push({ account, label, ...(action === 'video_gen' && { billing: plan ? 'plan' : 'api' }) })
  }
  const record = source.reference
    ? undefined
    : await ctx.credentials.describeRecord(credentialKey('llm-pi-ai', providerId))
  const reference = source.reference ?? source.environment
  if (
    record?.configured
      ? record.kind === 'api-key'
      : reference && (await ctx.credentials.describe(credentialRef(reference)).then((r) => r.configured))
  ) {
    if (mediaAccountEnabled(ctx, providerId)) {
      const key = planTool(action) || action === 'video_gen' ? await originalKey(ctx, source) : undefined
      if (eligibleKey(key, action, model)) add(providerId, source.name, isPlanKey(key))
    }
  }
  const { rows, names } = index ?? await accountRecords(ctx.credentials, [source])
  const label = names.get(providerId)
  if (label && result[0]) result[0].label = label
  for (const row of rows.filter((row) => row.provider === providerId && row.binding === source.binding)) {
    if (!mediaAccountEnabled(ctx, row.id)) continue
    const auth = await isolated(ctx.credentials, row).read(row.id)
    if (source.deviceLogin && (planTool(action) || planVideo(action, model)) && miniMaxGrant(auth, providerId)) {
      add(row.id, row.label, true)
    } else if (
      auth?.type === 'api_key' &&
      typeof auth.key === 'string' &&
      normalizeApiKey(auth.key).ok &&
      eligibleKey(auth.key, action, model)
    )
      add(row.id, row.label, isPlanKey(auth.key))
  }
  return result
}

// Share per-model eligibility across settings, discovery and the execution tool.
// 设置、技能查询和执行工具共用同一套模型与账号匹配规则。
export async function miniMaxOffers<T extends MediaSpec>(ctx: Context, provider: string, specs: T[], index?: MediaIndex) {
  const groups = new Map<string, Promise<MediaAccount[]>>()
  return Promise.all(specs.map(async model => {
    const { action, id } = model
    if (action !== 'vision' && action !== 'image_gen' && action !== 'video_gen' &&
      action !== 'speech' && action !== 'transcribe' && action !== 'search') {
      return { model, accounts: [], billing: model.billing }
    }
    const shared = planVideo(action, id)
    const group = shared ? id : action
    if (!groups.has(group)) groups.set(group, miniMaxAvailableAccounts(ctx, provider, action, id, index).catch(() => []))
    const accounts = await groups.get(group)!
    const kinds = new Set(accounts.map(a => a.billing))
    const billing = !shared ? model.billing : kinds.size === 1 ? accounts[0]!.billing! : 'both' as const
    return { model, accounts, billing }
  }))
}

// Resolve only the selected region and account. A removed alias cannot borrow the original key.
// 只读取指定地区和账号，删除的附加账号不得借用原有账号密钥。
export async function miniMaxCredential(
  ctx: Context,
  providerId: string,
  account?: string,
  action?: MiniMaxAction,
  model?: string
): Promise<MiniMaxAuth> {
  try {
    const source = route(ctx, providerId)
    const choices = await miniMaxAvailableAccounts(ctx, providerId, action, model)
    const selected = account ?? (choices.length === 1 ? choices[0]!.account : undefined)
    const choice = choices.find(choice => choice.account === selected)
    if (!selected || !choice) throw new Error()
    let value: string | undefined
    if (selected === providerId) {
      value = await originalKey(ctx, source)
    } else {
      const { rows } = await accountRecords(ctx.credentials, [source])
      const row = rows.find(
        (row) => row.id === selected && row.provider === providerId && row.binding === source.binding
      )
      if (!row) throw new Error()
      const store = isolated(ctx.credentials, row)
      const auth = await store.read(row.id)
      if (source.deviceLogin && (planTool(action) || planVideo(action, model)) && isMiniMax(providerId) && miniMaxGrant(auth, providerId)) {
        if (choice.billing === 'api') throw new Error()
        return { billing:'plan', providerId, account: selected, origin: origins[providerId],
          key: await miniMaxToken(store, row.id, providerId, AbortSignal.timeout(15000)) }
      }
      value = auth?.type === 'api_key' ? auth.key : undefined
    }
    if (typeof value !== 'string') throw new Error()
    const key = normalizeApiKey(value)
    if (!key.ok || !eligibleKey(key.value, action, model)) throw new Error()
    if (choice.billing && (choice.billing === 'plan') !== isPlanKey(key.value)) throw new Error()
    return {
      billing:isPlanKey(key.value)?'plan':'api',
      providerId: providerId as MiniMaxProvider,
      account: selected,
      origin: origins[providerId as MiniMaxProvider],
      key: key.value,
    }
  } catch {
    throw new Error('Select one configured MiniMax account in the requested region. No account fallback is allowed.')
  }
}

export async function boundedBody(response: Response, maxBytes: number) {
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('Media request returned HTTP ' + response.status + '.')
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing media response body.')
  const parts: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return Buffer.concat(parts, size)
      size += value.byteLength
      if (size > maxBytes) throw new Error('Media response exceeds the byte limit.')
      parts.push(value)
    }
  } finally {
    await reader.cancel()
  }
}

export async function miniMaxJson(auth: MiniMaxAuth, path: string, body: unknown, signal: AbortSignal) {
  if (!/^\/v1\/[a-zA-Z0-9_/?=&%.-]+$/.test(path)) throw new Error('Invalid MiniMax operation.')
  const json = body === undefined ? undefined : JSON.stringify(body)
  if (json && Buffer.byteLength(json) > jsonLimit)
    throw new Error('The MiniMax request exceeds the encoded byte limit.')
  const response = await fetch(auth.origin + path, {
    method: json === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: 'Bearer ' + auth.key,
      Accept: 'application/json',
      ...(json === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: json,
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
  })
  let data: unknown
  try {
    data = JSON.parse((await boundedBody(response, jsonLimit)).toString('utf8'))
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Invalid MiniMax JSON response.')
    throw error
  }
  if (!object(data) || !object(data.base_resp) || data.base_resp.status_code !== 0)
    throw new Error('MiniMax rejected the operation.')
  return data
}

export function publicIP(address: string) {
  if (isIP(address) === 6) return /^[23][0-9a-f]{3}:/i.test(address) && !/^2001:db8:/i.test(address)
  const parts = address.split('.').map(Number)
  return (
    isIP(address) === 4 &&
    parts[0]! > 0 &&
    parts[0]! < 224 &&
    ![10, 127].includes(parts[0]!) &&
    !(parts[0] === 169 && parts[1] === 254) &&
    !(parts[0] === 172 && parts[1]! >= 16 && parts[1]! <= 31) &&
    !(parts[0] === 192 && [0, 168].includes(parts[1]!)) &&
    !(parts[0] === 100 && parts[1]! >= 64 && parts[1]! <= 127) &&
    !(parts[0] === 198 && [18, 19].includes(parts[1]!))
  )
}

// Provider delivery URLs are fetched without credentials and must resolve to public HTTPS addresses.
// 资源下载不携带凭据，且只接受解析到公网地址的 HTTPS 链接。
export async function mediaAddress(value: unknown) {
  if (typeof value !== 'string') throw new Error('Missing Media delivery URL.')
  const url = URL.parse(value)
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    (url.port && url.port !== '443') ||
    !/^[a-z0-9.-]+$/i.test(url.hostname)
  )
    throw new Error('Invalid Media delivery URL.')
  const addresses = await lookup(url.hostname, { all: true })
  if (!addresses.length || addresses.some(({ address }) => !publicIP(address)))
    throw new Error('Non-public Media delivery URL.')
  return { url, address: addresses[0]! }
}

export async function downloadMedia(value: unknown, signal: AbortSignal, limit = resourceLimit) {
  const { url, address } = await mediaAddress(value)
  return new Promise<Buffer>((resolve, reject) => {
    const request = get(
      url,
      {
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
        family: address.family,
        lookup: (_hostname, _options, callback) => callback(null, address.address, address.family),
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy()
          reject(new Error('Media media download failed.'))
          return
        }
        const parts: Buffer[] = []
        let size = 0
        response.on('data', (part: Buffer) => {
          size += part.byteLength
          if (size > limit) {
            response.destroy(new Error('Media resource exceeds the byte limit.'))
            return
          }
          parts.push(part)
        })
        response.once('error', reject)
        response.once('end', () => resolve(Buffer.concat(parts, size)))
        response.once('aborted', () => reject(new Error('Media media download was interrupted.')))
      }
    )
    request.once('error', () => reject(new Error('Media media download failed.')))
  })
}

function string(value: unknown, name: string, limit = 2000) {
  if (typeof value !== 'string' || !value.trim() || [...value].length > limit) throw new Error('Invalid ' + name + '.')
  return value
}
function oneOf<T extends string | number>(value: unknown, choices: readonly T[], fallback?: T): T {
  if (value === undefined && fallback !== undefined) return fallback
  if (!choices.includes(value as T)) throw new Error('Unsupported MiniMax option.')
  return value as T
}
function numeric(value: unknown, fallback: number, min: number, max: number, integer = false) {
  const result = value === undefined ? fallback : value
  if (
    typeof result !== 'number' ||
    !Number.isFinite(result) ||
    result < min ||
    result > max ||
    (integer && !Number.isSafeInteger(result))
  ) {
    throw new Error('Invalid MiniMax numeric option.')
  }
  return result
}
function keys(params: Params, allowed: string[]) {
  if (Object.keys(params).some((key) => !allowed.includes(key)))
    throw new Error('Unexpected MiniMax option. Read the selected model help.')
}

type Files = Awaited<ReturnType<typeof imageFiles>>
async function imageData(files: Files, path: unknown) {
  const file = string(path, 'image filename', 4096)
  const ext = extname(file).toLowerCase()
  const mediaType =
    ext === '.jpg' || ext === '.jpeg'
      ? 'image/jpeg'
      : ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : undefined
  if (!mediaType) throw new Error('Use a JPEG, PNG or WebP input image.')
  const data = await files.read(file, inputLimit)
  const prepared = await prepareImageFile(
    { data, mediaType },
    {
      maxImageBytes: inputLimit,
      maxImagePixels: 64_000_000,
      maxImageDimension: 16_000,
      maxImagesPerMessage: 1,
      maxMessageImageBytes: inputLimit,
      mediaTypes: ['image/jpeg', 'image/png', 'image/webp'],
    },
    { maxBytes: 4 * 1024 ** 2, maxDimension: 2048, maxPixels: 4_194_304 }
  )
  return 'data:' + prepared.ref.mediaType + ';base64,' + Buffer.from(prepared.data).toString('base64')
}

export interface SpeechOptions {
  model: string
  text: string
  voiceId: string
  format?: 'mp3' | 'wav' | 'pcm' | 'flac' | 'opus' | 'pcmu_raw' | 'pcmu_wav'
  sampleRate?: number
  speed?: number
  volume?: number
  pitch?: number
  language?: string
  channels?: number
  bitrate?: number
  timestamps?: boolean
  pronunciations?: string[]
}
export async function miniMaxSpeech(auth: MiniMaxAuth, options: SpeechOptions, signal: AbortSignal) {
  const format = oneOf(options.format, ['mp3', 'wav', 'pcm', 'flac', 'opus', 'pcmu_raw', 'pcmu_wav'] as const, 'mp3')
  if (options.bitrate !== undefined && format !== 'mp3') throw new Error('Bitrate is supported only for MP3 output.')
  if (options.timestamps !== undefined && typeof options.timestamps !== 'boolean')
    throw new Error('Invalid subtitle option.')
  if (
    options.pronunciations !== undefined &&
    (!Array.isArray(options.pronunciations) ||
      options.pronunciations.length > 100 ||
      options.pronunciations.some((item) => typeof item !== 'string' || !item || item.length > 256))
  )
    throw new Error('Invalid pronunciation entries.')
  const body = {
    model: string(options.model, 'speech model', 128),
    text: string(options.text, 'speech text', 9999),
    stream: false,
    output_format: 'url',
    voice_setting: {
      voice_id: string(options.voiceId, 'voice identifier', 128),
      speed: numeric(options.speed, 1, 0.5, 2),
      vol: numeric(options.volume, 1, 0.01, 10),
      pitch: numeric(options.pitch, 0, -12, 12, true),
    },
    audio_setting: {
      format,
      sample_rate: oneOf(
        options.sampleRate,
        [8000, 16000, 22050, 24000, 32000, 44100],
        format === 'opus' ? 24000 : format.startsWith('pcmu') ? 8000 : 32000
      ),
      channel: oneOf(options.channels, [1, 2], 1),
      ...(format === 'mp3' ? { bitrate: oneOf(options.bitrate, [32000, 64000, 128000, 256000], 128000) } : {}),
    },
    ...(options.timestamps ? { subtitle_enable: true } : {}),
    ...(options.pronunciations?.length ? { pronunciation_dict: { tone: options.pronunciations } } : {}),
    ...(options.language === undefined ? {} : { language_boost: string(options.language, 'speech language', 64) }),
  }
  const data = await miniMaxJson(auth, '/v1/t2a_v2', body, signal)
  if (!object(data.data)) throw new Error('Missing MiniMax speech output.')
  const bytes = await downloadMedia(data.data.audio, signal)
  const subtitles =
    options.timestamps && data.data.subtitle_file
      ? await downloadMedia(data.data.subtitle_file, signal, 1024 ** 2)
      : undefined
  return {
    data: bytes,
    mimeType: {
      mp3: 'audio/mpeg',
      wav: 'audio/wav',
      pcm: 'audio/pcm',
      flac: 'audio/flac',
      opus: 'audio/opus',
      pcmu_raw: 'audio/basic',
      pcmu_wav: 'audio/wav',
    }[format],
    subtitles,
    usage: data.extra_info ?? null,
    cost: null,
  }
}

function select(catalog: MediaCatalog, flags: Visibility, params: Params, action: MiniMaxAction) {
  const provider = oneOf(params.provider, ['minimax', 'minimax-cn'] as const)
  const model = string(params.model, 'model', 128)
  const selected = mediaSpecs(catalog.provider('minimax'), provider, flags, action).find((item) => item.id === model)
  if (!selected) throw new Error('Unknown or disabled MiniMax media model.')
  if (params.account !== undefined) string(params.account, 'account', 128)
  return { provider, model, selected }
}

export const miniMaxTools = { image_gen: 'image_gen', video_gen: 'video_gen', speech: 'speech_gen', vision: 'media_read' } as const

export function miniMaxExtension(
  ctx: Context,
  catalog: MediaCatalog,
  flags: () => Visibility,
  action: keyof typeof miniMaxTools
): Extension {
  const name = miniMaxTools[action]
  const offers = async () => {
    const enabled = flags()
    const entries = await Promise.all((['minimax', 'minimax-cn'] as const).map(provider => {
      const models = mediaSpecs(catalog.provider('minimax'), provider, enabled, action)
      return miniMaxOffers(ctx, provider, models.map(m => ({ ...m, provider })))
    }))
    return entries.flat().flatMap(offer => {
      const choice = mediaAccountChoice(ctx, mediaKey(offer.model.provider, offer.model))
      const accounts = offer.accounts.filter(a => !choice || choice === a.account)
      return accounts.length ? [{ ...offer, accounts, billing: choice ? accounts[0]!.billing ?? offer.billing : offer.billing }] : []
    })
  }
  return {
    name,
    async available() {
      return (await offers()).length > 0
    },
    async help(params, policy) {
      const preference = preferredMedia(ctx, action)
      const available = (await offers()).map(({ model, accounts, billing }) => ({
        ...model, accounts, billing,
        ...(preference === mediaKey(model.provider, model) && { preferred: true }),
      }))
      return {
        policy,
        models: available.filter(
          (m) =>
            (params.model === undefined || m.id === params.model) &&
            (params.provider === undefined || m.provider === params.provider)
        ),
        parameters: {
          required: [
            'provider',
            'model',
            ...(action === 'vision'
              ? ['image', 'prompt']
              : action === 'speech'
                ? ['text', 'voice', 'output']
                : action === 'video_gen'
                  ? ['operation']
                  : ['prompt', 'output']),
          ],
          account: 'Specify a listed account if more than one is configured.',
          ...(action === 'vision' ? { image: 'JPEG, PNG or WebP path', prompt: 'Analysis instruction' } : {}),
          ...(action === 'image_gen'
            ? {
                action: 'generate',
                aspect_ratio: ['1:1', '16:9', '4:3', '3:2', '2:3', '3:4', '9:16', '21:9'],
                images: 'Optional local reference image paths, at most 3',
                width: 'Image 01 only: 512..2048 multiple of 8; requires height, excludes aspect_ratio',
                height: 'Image 01 only: 512..2048 multiple of 8',
                style_type: 'Image 01 Live only: 漫画, 元气, 中世纪, 水彩',
                style_weight: 'Image 01 Live only: greater than 0, at most 1; requires style_type',
                output: 'New .jpg or .jpeg filename',
                limits: 'Image 01 Live excludes 21:9. One image is generated per call.',
              }
            : {}),
          ...(action === 'speech'
            ? {
                format: ['mp3', 'wav', 'pcm', 'flac', 'opus', 'pcmu_raw', 'pcmu_wav'],
                sample_rate: [8000, 16000, 22050, 24000, 32000, 44100],
                channels: [1, 2],
                bitrate: 'MP3 only: 32000, 64000, 128000, 256000',
                timestamps: 'Save optional subtitle JSON beside the output',
                pronunciations: 'At most 100 MiniMax pronunciation_dict.tone strings',
                speed: '0.5..2',
                volume: 'greater than 0, at most 10',
                pitch: '-12..12',
                language: 'MiniMax language_boost',
                voice: 'Built-in or account voice ID',
                output: 'New filename matching format, pcmu_raw uses .pcm and pcmu_wav uses .wav',
              }
            : {}),
          ...(action === 'video_gen'
            ? {
                operation: ['submit', 'status'],
                task_id: 'Required for status',
                prompt: 'Required for submit',
                duration: [6, 10],
                resolution: ['512P', '768P', '1080P'],
                first_frame: 'Local image path',
                last_frame: 'Only Hailuo-02; requires first_frame',
                subject_reference: 'Required for S2V-01',
                output: 'New .mp4 filename for successful status download',
              }
            : {}),
        },
      }
    },
    preview(params) {
      const { provider, model } = select(catalog, flags(), params, action)
      return provider + ' · ' + model + ' · ' + action + '\n' + JSON.stringify(params)
    },
    async run(params, exec, approved) {
      const { provider, model, selected: spec } = select(catalog, flags(), params, action)
      const key = mediaKey(provider, spec)
      const account = mediaAccountChoice(ctx, key)
      if (account && params.account !== undefined && params.account !== account) throw new Error('MiniMax account not selected.')
      const output = params.output === undefined ? undefined : string(params.output, 'output filename', 4096)
      const files = await imageFiles(ctx, exec, output)
      let capture: import('./meter.ts').Capture
      async function auth() {
        const result = await miniMaxCredential(ctx, provider, account ?? params.account as string | undefined, action, model)
        if (account !== mediaAccountChoice(ctx, key)) throw new Error('MiniMax account selection changed.')
        select(catalog, flags(), params, action)
        approved()
        exec.signal.throwIfAborted()
        const record = meter(ctx,provider,result.account,model,action)
        capture = (raw,info) => record(raw,{ billing:result.billing, ...info })
        return result
      }
      const base = ['provider', 'model', 'account', 'output']
      if (action === 'vision') {
        keys(params, [...base, 'image', 'prompt'])
        const body = {
          image_url: await imageData(files, params.image),
          prompt: string(params.prompt, 'analysis instruction'),
        }
        const reply = await miniMaxJson(await auth(), '/v1/coding_plan/vlm', body, exec.signal)
        if (typeof reply.content !== 'string') throw new Error('Invalid MiniMax vision response.')
        capture!(reply)
        return { text: reply.content, usage: reply.usage ?? null, cost: null }
      }
      if (action === 'speech') {
        keys(params, [
          ...base,
          'text',
          'voice',
          'format',
          'sample_rate',
          'speed',
          'volume',
          'pitch',
          'language',
          'channels',
          'bitrate',
          'timestamps',
          'pronunciations',
        ])
        const format = oneOf(
          params.format,
          ['mp3', 'wav', 'pcm', 'flac', 'opus', 'pcmu_raw', 'pcmu_wav'] as const,
          'mp3'
        )
        const extension = format === 'pcmu_raw' ? 'pcm' : format === 'pcmu_wav' ? 'wav' : format
        if (!output || extname(output).toLowerCase() !== '.' + extension)
          throw new Error('The output extension must match the speech format.')
        const subtitleFiles = params.timestamps ? await imageFiles(ctx, exec, output + '.json') : undefined
        const result = await miniMaxSpeech(
          await auth(),
          {
            model,
            text: string(params.text, 'text', 9999),
            voiceId: string(params.voice, 'voice', 128),
            format,
            sampleRate: params.sample_rate as number | undefined,
            speed: params.speed as number | undefined,
            volume: params.volume as number | undefined,
            pitch: params.pitch as number | undefined,
            language: params.language as string | undefined,
            channels: params.channels as number | undefined,
            bitrate: params.bitrate as number | undefined,
            timestamps: params.timestamps as boolean | undefined,
            pronunciations: params.pronunciations as string[] | undefined,
          },
          exec.signal
        )
        capture!({ extra_info:result.usage })
        await files.write(result.data)
        if (result.subtitles && subtitleFiles) await subtitleFiles.write(result.subtitles)
        return {
          path: output,
          mimeType: result.mimeType,
          subtitles: result.subtitles ? output + '.json' : undefined,
          usage: result.usage,
          cost: result.cost,
        }
      }
      if (action === 'image_gen') {
        keys(params, [
          ...base,
          'action',
          'prompt',
          'images',
          'aspect_ratio',
          'width',
          'height',
          'seed',
          'prompt_optimizer',
          'aigc_watermark',
          'style_type',
          'style_weight',
        ])
        if (params.action !== undefined && params.action !== 'generate')
          throw new Error('MiniMax image models generate images with optional references.')
        if (!output || !/^\.jpe?g$/i.test(extname(output))) throw new Error('Use a new JPEG output filename.')
        const body: Params = { model, prompt: string(params.prompt, 'prompt', 1500), n: 1, response_format: 'base64' }
        if (params.images !== undefined) {
          if (!Array.isArray(params.images) || params.images.length > 3)
            throw new Error('Use at most three reference images.')
          body.subject_reference = await Promise.all(
            params.images.map(async (p) => ({ type: 'character', image_file: await imageData(files, p) }))
          )
        }
        if (params.width !== undefined || params.height !== undefined) {
          if (model !== 'image-01' || params.aspect_ratio !== undefined)
            throw new Error('Custom dimensions require image-01 and exclude aspect_ratio.')
          for (const k of ['width', 'height']) {
            const n = numeric(params[k], 0, 512, 2048, true)
            if (n % 8) throw new Error('Image dimensions must be multiples of 8.')
            body[k] = n
          }
        }
        if (params.aspect_ratio !== undefined)
          body.aspect_ratio = oneOf(params.aspect_ratio, ['1:1', '16:9', '4:3', '3:2', '2:3', '3:4', '9:16', '21:9'])
        if (model === 'image-01-live' && params.aspect_ratio === '21:9')
          throw new Error('Image 01 Live does not support 21:9.')
        if (params.style_type !== undefined) {
          if (model !== 'image-01-live') throw new Error('Style presets require Image 01 Live.')
          body.style = {
            style_type: oneOf(params.style_type, ['漫画', '元气', '中世纪', '水彩']),
            ...(params.style_weight === undefined
              ? {}
              : { style_weight: numeric(params.style_weight, 1, Number.MIN_VALUE, 1) }),
          }
        } else if (params.style_weight !== undefined) throw new Error('Style weight requires a style preset.')
        if (params.seed !== undefined) body.seed = numeric(params.seed, 0, 0, Number.MAX_SAFE_INTEGER, true)
        for (const k of ['prompt_optimizer', 'aigc_watermark'])
          if (params[k] !== undefined) {
            if (typeof params[k] !== 'boolean') throw new Error('Invalid image boolean option.')
            body[k] = params[k]
          }
        const reply = await miniMaxJson(await auth(), '/v1/image_generation', body, exec.signal)
        if (!object(reply.data)) throw new Error('Missing MiniMax image result.')
        capture!(reply,{ amounts:{ images:1 } })
        const encoded = Array.isArray(reply.data.image_base64) ? reply.data.image_base64[0] : undefined
        let data: Uint8Array
        if (typeof encoded === 'string') {
          data = Buffer.from(encoded, 'base64')
          if (Buffer.from(data).toString('base64') !== encoded || data.byteLength > inputLimit)
            throw new Error('Invalid MiniMax image bytes.')
        } else
          data = await downloadMedia(
            Array.isArray(reply.data.image_urls) ? reply.data.image_urls[0] : undefined,
            exec.signal,
            inputLimit
          )
        if (data[0] !== 0xff || data[1] !== 0xd8) throw new Error('MiniMax returned a non-JPEG image.')
        await prepareImageFile(
          { data, mediaType: 'image/jpeg' },
          {
            maxImageBytes: inputLimit,
            maxImagePixels: 16_777_216,
            maxImageDimension: 8192,
            maxImagesPerMessage: 1,
            maxMessageImageBytes: inputLimit,
            mediaTypes: ['image/jpeg'],
          },
          { maxBytes: inputLimit, maxDimension: 8192, maxPixels: 16_777_216 }
        )
        await files.write(data)
        return { path: output, mimeType: 'image/jpeg', usage: reply.metadata ?? null, cost: null }
      }
      keys(params, [
        ...base,
        'operation',
        'task_id',
        'prompt',
        'duration',
        'resolution',
        'first_frame',
        'last_frame',
        'subject_reference',
        'prompt_optimizer',
      ])
      const operation = oneOf(params.operation, ['submit', 'status'] as const)
      if (operation === 'submit') {
        if (params.task_id !== undefined) throw new Error('Task ID is only valid for status.')
        const body: Params = {
          model,
          prompt: string(params.prompt, 'prompt'),
          duration: oneOf(params.duration, [6, 10], 6),
        }
        if (params.resolution !== undefined)
          body.resolution = oneOf(
            params.resolution,
            model === 'MiniMax-Hailuo-2.3' || model === 'MiniMax-Hailuo-2.3-Fast'
              ? ['768P', '1080P']
              : ['512P', '768P', '1080P']
          )
        if (params.first_frame !== undefined) body.first_frame_image = await imageData(files, params.first_frame)
        if (model === 'MiniMax-Hailuo-2.3-Fast' && !body.first_frame_image)
          throw new Error('This video model requires a first frame.')
        if (params.last_frame !== undefined) {
          if (model !== 'MiniMax-Hailuo-02' || !body.first_frame_image)
            throw new Error('Last frame requires Hailuo-02 and a first frame.')
          body.last_frame_image = await imageData(files, params.last_frame)
        }
        if (model === 'S2V-01')
          body.subject_reference = [{ type: 'character', image: [await imageData(files, params.subject_reference)] }]
        else if (params.subject_reference !== undefined) throw new Error('Character reference requires S2V-01.')
        if (params.prompt_optimizer !== undefined) {
          if (typeof params.prompt_optimizer !== 'boolean') throw new Error('Invalid optimizer option.')
          body.prompt_optimizer = params.prompt_optimizer
        }
        const selected = await auth(),
          reply = await miniMaxJson(selected, '/v1/video_generation', body, exec.signal)
        const task = string(reply.task_id, 'video task ID', 128)
        capture!(reply,{ task, status:'submitted', amounts:{ seconds:Number(body.duration), clips:1 },
          resolution:typeof body.resolution === 'string' ? body.resolution.toLowerCase() : model === 'S2V-01' ? '720p' : undefined })
        return {
          provider,
          account: selected.account,
          model,
          task_id: task,
          status: 'submitted',
          cost: null,
          instructions: 'Retain this task ID. Poll operation status on this same account. Do not resubmit.',
        }
      }
      keys(params, [...base, 'operation', 'task_id'])
      if (output && extname(output).toLowerCase() !== '.mp4')
        throw new Error('Provide a new .mp4 output filename to retrieve this completed task.')
      const task = string(params.task_id, 'video task ID', 128)
      const selected = await auth(),
        reply = await miniMaxJson(
          selected,
          '/v1/query/video_generation?task_id=' + encodeURIComponent(task),
          undefined,
          exec.signal
        )
      if (reply.task_id !== undefined && reply.task_id !== task) throw new Error('Unexpected MiniMax task ID.')
      const status = oneOf(reply.status, ['Preparing', 'Queueing', 'Processing', 'Success', 'Failed'])
      if (status === 'Success' || status === 'Failed')
        capture!(reply,{ task, resume:true, status:status === 'Success' ? 'completed' : 'failed' })
      if (status !== 'Success') return { provider, account: selected.account, model, task_id: task, status, cost: null }
      const file = string(reply.file_id, 'video file ID', 128)
      if (!output)
        return { provider, account: selected.account, model, task_id: task, status, file_id: file, cost: null }
      const result = await miniMaxJson(
        selected,
        '/v1/files/retrieve?file_id=' + encodeURIComponent(file),
        undefined,
        exec.signal
      )
      if (!object(result.file)) throw new Error('Missing MiniMax video file.')
      const data = await downloadMedia(result.file.download_url, exec.signal)
      if (data.byteLength < 12 || data.toString('ascii', 4, 8) !== 'ftyp') throw new Error('Invalid MiniMax MP4 file.')
      await files.write(data)
      return {
        provider,
        account: selected.account,
        model,
        task_id: task,
        status,
        path: output,
        mimeType: 'video/mp4',
        cost: null,
      }
    },
  }
}

export function minimaxExtensions(ctx: Context, catalog: MediaCatalog, flags: () => Visibility) {
  return (['video_gen', 'speech', 'vision'] as const).map((action) => miniMaxExtension(ctx, catalog, flags, action))
}
