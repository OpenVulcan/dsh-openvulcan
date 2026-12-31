import { object } from '../extensions/http.ts'
import type { Generation } from './design-plans.ts'

export type VideoSpec = { resolutions: string[]; ratios: string[]; durations: number[]; frameRole: 'first_frame' | 'unspecified' | 'none' }

// The workspace can narrow the signed limits. Preserve exact upstream spelling (4K versus 4k).
// 当前工作区可以缩小签名规格范围，发送时保留供应商要求的大小写。
export function videoSpec(data: unknown): VideoSpec | undefined {
  if (!object(data)) return
  const values = (field: unknown) => object(field) && Array.isArray(field.values) ? field.values : []
  const resolutions = values(data.resolutions).filter((v): v is string => typeof v === 'string')
  const ratios = values(data.ratios).filter((v): v is string => typeof v === 'string')
  const durations = values(data.durations).filter((v): v is number => Number.isSafeInteger(v) && v > 0)
  if (!resolutions.length || !ratios.length || !durations.length) return
  // Cache only what the account reported. Reapply the current catalog on every use.
  // 只缓存账号原始声明，使用时重新应用当前清单。
  const roles = data.supported_image_roles
  const frameRole = typeof data.max_input_images !== 'number' || !(data.max_input_images > 0) ? 'none'
    : roles === undefined ? 'unspecified' : Array.isArray(roles) && roles.includes('first_frame') ? 'first_frame' : 'none'
  return { resolutions, ratios, durations, frameRole }
}

export function allowsFirstFrame(design?: Generation, spec?: VideoSpec) {
  return !!design?.firstFrame && (spec?.frameRole === 'first_frame' ||
    spec?.frameRole === 'unspecified' && design.firstFrame === 'allowMissingRole')
}

export function videoOptions(design: Generation | undefined, spec: VideoSpec | undefined) {
  if (!spec || !design?.duration) return
  const [min, max] = design.duration
  const duration = spec.durations.filter(n => n >= min && n <= max)
  const resolution = design.resolutions.flatMap(r => spec.resolutions.find(s => s.toLowerCase() === r.toLowerCase()) ?? [])
  const ratio = design.ratios.filter(r => spec.ratios.includes(r))
  if (duration.length && resolution.length && ratio.length) return { duration, resolution, ratio }
}
