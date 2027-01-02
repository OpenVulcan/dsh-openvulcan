// Approximate input components only. They never enter reported usage or pricing.
// 仅展示输入组成的估算，不参与实际用量和计费。
export const contextKind = 'ovbot-memory-context'
export function tokens(text: string) {
  return Math.ceil((text.length + (text.match(/[^\x00-\x7f]/g)?.length ?? 0) * 3) / 4)
}

export function toolTokens(tools?: readonly unknown[]) {
  return tools?.reduce<number>((n, tool) => n + tokens(JSON.stringify(tool)),0) ?? 0
}

type Components = { systemTokens: number; toolsTokens: number; messageTokens: number }

// The host's composition is heuristic. Allocate the displayed total using
// cumulative boundaries so rounding never adds tokens or changes billing.
// 分项只用于显示。按累计占比分界，避免独立舍入后超过实测总量。
export function contextParts(used: number, parts?: Components) {
  if (!parts) return
  const { systemTokens, toolsTokens, messageTokens } = parts
  const total = systemTokens + toolsTokens + messageTokens
  if (total === used) return parts
  if (!total) return
  const first = Math.round(used * systemTokens / total)
  const second = Math.round(used * (systemTokens + toolsTokens) / total)
  return { systemTokens: first, toolsTokens: second - first, messageTokens: used - second }
}
