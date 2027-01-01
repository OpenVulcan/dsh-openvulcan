import { DEFAULT_MAX_IMAGE_BYTES, DEFAULT_MAX_IMAGE_DIMENSION, DEFAULT_MAX_IMAGE_PIXELS,
  prepareImageFile } from '@deepseek-ai/dsh-attachment-local'
import type { ImageAttachmentLimits } from '@deepseek-ai/dsh-attachment/types'
import { formatOf, type Format, type imageOptions } from './options.ts'
import { imagePrices, imageUsage } from './cost.ts'
import { openAIBaseURL, type imageFiles } from './access.ts'

type Options = ReturnType<typeof imageOptions>
type Files = Awaited<ReturnType<typeof imageFiles>>
const MiB = 1024 ** 2
const timeout = 300_000
const requestLimit = 48 * MiB
const resultLimit = DEFAULT_MAX_IMAGE_BYTES
const base64Size = (bytes: number) => Math.ceil(bytes / 3) * 4
const responseLimit = base64Size(resultLimit) + MiB
const inputLimit = 16 * MiB
const overlayLimit = 4 * MiB
const normalized = { maxPixels: 16_777_216, maxDimension: 8192, maxBytes: inputLimit }
export const fileLimits = {
  sourceBytes: DEFAULT_MAX_IMAGE_BYTES, normalized, overlayBytes: overlayLimit, requestBytes: requestLimit,
}
const limits: ImageAttachmentLimits = {
  maxImageBytes: DEFAULT_MAX_IMAGE_BYTES, maxImagePixels: DEFAULT_MAX_IMAGE_PIXELS,
  maxImageDimension: DEFAULT_MAX_IMAGE_DIMENSION, maxImagesPerMessage: 1,
  maxMessageImageBytes: DEFAULT_MAX_IMAGE_BYTES, mediaTypes: ['image/jpeg', 'image/webp', 'image/png'],
}

async function prepare(data: Uint8Array, format: Format, keepDimensions = false) {
  // Validate by decoding. Keep the original output intact, including provider provenance.
  // 解码核验实际格式。模型返回的图片按原始字节保存，保留来源信息。
  const policy = keepDimensions ? { maxPixels: limits.maxImagePixels, maxDimension: limits.maxImageDimension,
    maxBytes: limits.maxImageBytes } : normalized
  return prepareImageFile({ data, mediaType: 'image/' + format as 'image/png' | 'image/jpeg' | 'image/webp' }, limits, policy)
}

export async function portraitThumbnail(data: Uint8Array) {
  const mediaType = data[0] === 0xff ? 'image/jpeg' : data[0] === 0x89 ? 'image/png' : 'image/webp'
  const size = 256
  const policy = { maxDimension: size, maxPixels: size * size, maxBytes: 96 * 1024 }
  const image = await prepareImageFile({ data, mediaType }, limits, policy)
  if (image.data.byteLength > policy.maxBytes || Math.max(image.ref.width, image.ref.height) > size)
    throw new Error('Portrait exceeds thumbnail limits.')
  return 'data:' + image.ref.mediaType + ';base64,' + Buffer.from(image.data).toString('base64')
}

export async function imagePixels(data:Uint8Array, format:string) {
  if (format !== 'png' && format !== 'jpg' && format !== 'webp') return
  const { ref } = await prepare(data,format==='jpg'?'jpeg':format,true)
  return ref.width * ref.height
}

async function payload(files: Files, options: Options) {
  const { sources, overlay, overlayPath } = options
  const body = { ...options.body }
  const images = []
  let remaining = requestLimit - Buffer.byteLength(JSON.stringify(body))
  function encode(data: Uint8Array, mediaType: string) {
    remaining -= base64Size(data.byteLength)
    if (remaining < 0) throw new Error('The image request would exceed the encoded byte limit. Use smaller or fewer files.')
    return { image_url: 'data:' + mediaType + ';base64,' + Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64') }
  }

  let first
  for (const path of sources) {
    const format = formatOf(path)
    const original = await files.read(path, limits.maxImageBytes)
    const prepared = await prepare(original, format, !first && !!overlay)
    if (prepared.data.byteLength > inputLimit) throw new Error('Source image exceeds the normalized input limit.')
    first ??= prepared.ref
    images.push(encode(prepared.data, prepared.ref.mediaType))
  }
  if (overlay && overlayPath) {
    const original = await files.read(overlayPath, overlayLimit)
    const { ref } = await prepare(original, 'png', true)
    if (ref.width !== first?.width || ref.height !== first.height || ![4, 6].includes(original[25]!)) {
      throw new Error('Use a PNG mask or markup with an alpha channel matching the first image dimensions.')
    }
    body[overlay] = encode(original, 'image/png')
  }
  if (images.length) body.images = images
  const json = JSON.stringify(body)
  if (Buffer.byteLength(json) > requestLimit) throw new Error('The encoded image request is too large.')
  return json
}

async function result(response: Response, format: Format) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error()
  const chunks = []
  let size = 0
  try {
    if (Number(response.headers.get('content-length')) > responseLimit) throw new Error()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > responseLimit) throw new Error()
      chunks.push(value)
    }
  } finally { await reader.cancel() }
  const { data, usage } = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  if (!Array.isArray(data) || data.length !== 1) throw new Error()
  const encoded = data[0]?.b64_json
  if (typeof encoded !== 'string' || !encoded || encoded.length > base64Size(resultLimit)) throw new Error()
  const bytes = Buffer.from(encoded, 'base64')
  if (bytes.length > resultLimit || bytes.toString('base64') !== encoded) throw new Error()
  const { ref } = await prepare(bytes, format, true)
  return { bytes, width: ref.width, height: ref.height, usage }
}

export async function requestImage(files: Files, options: Options, key: () => Promise<string>, signal: AbortSignal, capture?: import('./meter.ts').Capture, prices = imagePrices()) {
  signal.throwIfAborted()
  const body = await payload(files, options)
  const token = await key()
  signal.throwIfAborted()
  const operation = options.action === 'generate' ? 'generations' : 'edits'
  let response: Response
  // A failed read after dispatch can still mean a paid generation. Never retry it here.
  // 请求发出后即使读取失败也可能产生费用，此处绝不自动重试。
  try {
    response = await fetch(openAIBaseURL + '/images/' + operation, {
      method: 'POST', redirect: 'error', credentials: 'omit', body,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    })
  } catch {
    capture?.(undefined,{ status:'interrupted' })
    throw new Error('OpenAI image request outcome unknown. Check usage before retrying.')
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    capture?.(undefined,{ status:'failed' })
    throw new Error('OpenAI Images returned HTTP ' + response.status + '. Check model access, options and usage before retrying.')
  }
  let image
  try { image = await result(response, options.format) }
  catch { capture?.(undefined,{ status:'interrupted' }); throw new Error('OpenAI returned an invalid, oversized or incomplete image. The request may have been billed. Do not retry automatically.') }
  capture?.({ usage:image.usage },{ amounts:{ images:1 },pixels:image.width*image.height })
  try {
    signal.throwIfAborted()
    await files.write(image.bytes)
  } catch { throw new Error('Image generation succeeded but saving the output failed. Inspect the target before retrying the paid request.') }
  return { action: options.action, model: options.body.model, output: options.output, format: options.format,
    bytes: image.bytes.length, width: image.width, height: image.height, ...imageUsage(image.usage, options.body.model, prices, operation === 'generations' ? 'image_gen' : 'image_edit') }
}
