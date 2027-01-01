import type { Context } from '@deepseek-ai/cordis'
import { exposeFeature } from './feature.ts'

export { Config } from './feature.ts'
export const inject = ['openvulcanControl', 'openvulcanAssistantRuntime', 'tools', 'systemPrompt']

export function apply(ctx: Context) {
  ctx.openvulcanAssistantRuntime.memory(ctx)
  exposeFeature(ctx)
}
