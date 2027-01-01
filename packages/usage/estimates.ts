// Approximate input components only. They never enter reported usage or pricing.
// 仅展示输入组成的估算，不参与实际用量和计费。
export const contextKind = 'ovbot-memory-context'
export function tokens(text: string) {
  return Math.ceil((text.length + (text.match(/[^\x00-\x7f]/g)?.length ?? 0) * 3) / 4)
}

export function toolTokens(tools?: readonly unknown[]) {
  return tools?.reduce<number>((n, tool) => n + tokens(JSON.stringify(tool)),0) ?? 0
}
