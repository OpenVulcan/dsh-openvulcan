import type { Context } from '@deepseek-ai/cordis'
import { installEnvironment } from '../../environment/host.ts'
import { exposeFeature } from './feature.ts'
export { Config } from './feature.ts'

export const inject = ['openvulcanControl', 'openvulcanToolbox', 'credentials', 'workspaceRegistry']

export function apply(ctx: Context) {
  exposeFeature(ctx)
  installEnvironment(ctx)
}
