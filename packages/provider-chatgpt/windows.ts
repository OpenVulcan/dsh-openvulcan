export interface PlanWindow {
  recommended: number
  maximum?: number
}

export type WindowPreferences = Readonly<Record<string, number>>

// Auto follows future changes to the account catalog. A fixed choice remains a token count.
// 自动模式跟随账号目录变化，手动档位按 token 数保存。
export const automaticWindow = 0
export const windowPresets = [272_000, 375_000, 500_000, 1_000_000] as const

function tokens(value: unknown) {
  if (value == null) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error('Invalid ChatGPT context window.')
  }
  return value
}

export function readWindow(entry: Record<string, unknown>): PlanWindow | undefined {
  const maximum = tokens(entry.max_context_window)
  const recommended = tokens(entry.context_window) ?? maximum
  if (recommended === undefined) return undefined
  if (maximum !== undefined && recommended > maximum) throw new Error('Inconsistent ChatGPT context window.')
  return { recommended, maximum }
}

// Do not infer a higher ceiling from the public API catalog when the plan omits it.
// 套餐未声明可调上限时，不借用公共 API 的更高上限。
export function windowCeiling(bounds: PlanWindow) {
  return bounds.maximum ?? bounds.recommended
}

export function effectiveWindow(bounds: PlanWindow, preference = automaticWindow) {
  if (preference === automaticWindow) return bounds.recommended
  return Math.min(preference, windowCeiling(bounds))
}

export function windowOptions(bounds: PlanWindow, preference = automaticWindow) {
  const values = new Set<number>(windowPresets)
  values.add(bounds.recommended)
  if (bounds.maximum !== undefined) values.add(bounds.maximum)
  if (preference !== automaticWindow) values.add(preference)
  return [...values].sort((a, b) => a - b)
}
