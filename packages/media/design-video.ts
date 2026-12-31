import { object } from '../extensions/http.ts'

export type VideoSpec = { resolutions: string[]; ratios: string[]; durations: number[]; firstFrame: boolean }

// The workspace can narrow the signed limits. Preserve exact upstream spelling (4K versus 4k).
// 当前工作区可以缩小签名规格范围，发送时保留供应商要求的大小写。
export function videoSpec(id: string, data: unknown): VideoSpec | undefined {
  if (!object(data)) return
  const values = (field: unknown) => object(field) && Array.isArray(field.values) ? field.values : []
  const resolutions = values(data.resolutions).filter((v): v is string => typeof v === 'string')
  const ratios = values(data.ratios).filter((v): v is string => typeof v === 'string')
  const durations = values(data.durations).filter((v): v is number => Number.isSafeInteger(v) && v > 0)
  if (!resolutions.length || !ratios.length || !durations.length) return
  // The Cloud video guide specifies first_frame for these models without a roles field.
  // 云视频文档明确支持首帧、但目录未返回角色字段的模型。
  const firstFrame = typeof data.max_input_images === 'number' && data.max_input_images > 0 &&
    (Array.isArray(data.supported_image_roles) ? data.supported_image_roles.includes('first_frame') :
      data.supported_image_roles === undefined && ['happywan', 'wan3.0-video', 'kling-4.5-preview'].includes(id))
  return { resolutions, ratios, durations, firstFrame }
}
