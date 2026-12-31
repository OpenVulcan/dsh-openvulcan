import { designBase, designListing } from '../accounts/open-design.ts'
import { boundedJSON, object } from '../extensions/http.ts'
import type { Rule } from './manifest.ts'
import { videoSpec, type VideoSpec } from './design-video.ts'

export const mediaRoot = 'api/v1/media/'
type Profiles = Record<string, string[]>
type Options = NonNullable<Rule['options']>
export interface ImageSpec {
  generations: Profiles
  edits?: Profiles
  options: Options
  formats: string[]
}

const resolutionPattern = /^(1|1\.5|2|3|4|8)K$/
const ratioPattern = /^[1-9]\d?:[1-9]\d?$/
const imageFields = ['quality', 'complexity', 'thinking_level', 'background', 'prompt_optimization_mode',
  'optimize_prompt', 'watermark', 'web_search', 'image_search']
const imageFormats = ['png', 'jpeg', 'webp']

function optionValues(values: unknown): values is (string | boolean)[] {
  return Array.isArray(values) && values.length > 0 && values.length <= 16 &&
    values.every(v => typeof v === 'boolean' || (typeof v === 'string' && /^[a-z_]{1,24}$/.test(v)))
}

function profiles(value: unknown): Profiles | undefined {
  if (!object(value) || !Array.isArray(value.profiles) || !object(value.default)) return
  const result: Profiles = {}
  const { resolution, aspect_ratio } = value.default
  const priority = (p: unknown) => object(p) && p.resolution === resolution ? (p.aspect_ratio === aspect_ratio ? 2 : 1) : 0
  for (const entry of value.profiles.toSorted((a, b) => priority(b) - priority(a))) {
    if (!object(entry)) continue
    const { resolution: size, aspect_ratio: ratio } = entry
    if (typeof size !== 'string' || !resolutionPattern.test(size) ||
      typeof ratio !== 'string' || !ratioPattern.test(ratio)) continue
    const ratios = result[size] ??= []
    if (!ratios.includes(ratio)) ratios.push(ratio)
  }
  if (typeof resolution === 'string' && typeof aspect_ratio === 'string' && result[resolution]?.includes(aspect_ratio)) return result
}

// Model identity comes from the signed catalog. Only allow known options from the
// selected credential's profiles, never remote URLs, headers or parameter names.
// 模型身份来自签名清单，仅从所选凭据的规格读取允许的选项，不接受远端指定地址、请求头或参数名。
export const designMedia = designListing(async key => {
  const response = await fetch(new URL('/' + mediaRoot + 'models', designBase).href, {
    headers: { Authorization: 'Bearer ' + key }, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(8000),
  })
  if (!response.ok) { await response.body?.cancel(); throw new Error('OpenDesign media profiles unavailable.') }
  const data = await boundedJSON(response)
  if (!object(data) || !Array.isArray(data.models)) throw new Error('Invalid OpenDesign media listing.')
  const images = new Map<string, ImageSpec>()
  const videos = new Map<string, VideoSpec>()
  for (const row of data.models) {
    if (!object(row) || row.enabled !== true || typeof row.id !== 'string') continue
    const c = row.capabilities
    if (row.kind === 'video') {
      const video = videoSpec(row.id, c)
      if (video) videos.set(row.id, video)
      continue
    }
    if (row.kind !== 'image') continue
    if (!object(c) || !object(c.profiles)) continue
    const generations = profiles(c.profiles.generations)
    if (!generations) continue
    const edits = c.edits === true && typeof c.max_input_images === 'number' && c.max_input_images >= 1
      ? profiles(c.profiles.edits) : undefined
    const parameters = object(c.parameters) ? c.parameters : {}
    const options: Options = {}
    for (const field of imageFields) {
      const spec = field === 'quality' ? c.quality : parameters[field]
      if (!object(spec)) continue
      const values = spec.type === 'boolean' ? [false, true] : spec.values
      if (!optionValues(values)) continue
      options[field] = values.toSorted((a,b) => Number(b === spec.default) - Number(a === spec.default))
    }
    const format = parameters.output_format
    const allowed = object(format) && Array.isArray(format.values) ? format.values : []
    const formats = imageFormats.filter(f => allowed.includes(f))
    images.set(row.id, { generations, edits, options, formats })
  }
  return { images, videos }
})

function savedProfiles(value: unknown): value is Profiles {
  return object(value) && Object.keys(value).length > 0 && Object.entries(value).every(([size, ratios]) =>
    resolutionPattern.test(size) && Array.isArray(ratios) && ratios.length > 0 &&
    ratios.every(r => typeof r === 'string' && ratioPattern.test(r)))
}

export function restoreDesignMedia(value: unknown) {
  if (!object(value) || !Array.isArray(value.images) || !Array.isArray(value.videos)) return
  const images = new Map<string, ImageSpec>()
  const videos = new Map<string, VideoSpec>()
  for (const pair of value.images) {
    if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !object(pair[1])) return
    const [id, spec] = pair
    if (!savedProfiles(spec.generations) || (spec.edits !== undefined && !savedProfiles(spec.edits)) ||
        !object(spec.options) || !Object.entries(spec.options).every(([k, v]) => imageFields.includes(k) && optionValues(v)) ||
        !Array.isArray(spec.formats) || !spec.formats.every((f: string) => imageFormats.includes(f))) return
    images.set(id, { generations: spec.generations, edits: spec.edits,
      options: spec.options as Options, formats: spec.formats })
  }
  for (const pair of value.videos) {
    if (!Array.isArray(pair) || typeof pair[0] !== 'string' || !object(pair[1])) return
    const [id, spec] = pair
    if (typeof spec.firstFrame !== 'boolean') return
    const video = videoSpec(id, { resolutions: { values: spec.resolutions }, ratios: { values: spec.ratios },
      durations: { values: spec.durations }, max_input_images: 1, supported_image_roles: spec.firstFrame ? ['first_frame'] : [] })
    if (!video) return
    videos.set(id, video)
  }
  return { images, videos }
}
