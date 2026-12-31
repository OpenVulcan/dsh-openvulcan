import type { GenerationSpec, MediaEntry, PlanLimit, Provider } from '../model-catalog/runtime.ts'

export type Generation = GenerationSpec & { limits?: PlanLimit[] }
export const designCredits = 'https://open-design.ai/zh/model-credits/'

// Offer ceilings are advisory. They never grant access or expand a model's supported options.
// 活动上限仅供参考，不能授予调用权限或扩大模型支持的参数范围。
export function formatLimits(limits: PlanLimit[]) {
  return limits.map(l => [l.plans.join(' / '), l.resolution, ...(l.seconds ? [l.seconds + 's'] : [])].join(' ')).join(' · ')
}

export function generationInfo(provider: Provider | undefined, model: MediaEntry['models'][number]): Generation | undefined {
  const spec = model.generation
  if (!spec) return model.design
  const limits = provider?.plans?.offers?.find(o => o.id === spec.offer)?.limits
  return limits ? { ...spec, limits } : spec
}
