import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Visibility } from '../../core/catalog.ts'
import { automaticWindow, type WindowPreferences } from '../../provider-chatgpt/windows.ts'
import { appearanceDefaults, skinChoices } from '../../theme/options.ts'

// This stable namespace owns the existing profile, even when a feature is disabled.
// 主控保留旧配置的命名空间，停用子插件不会清空模型选择和外观。
export const Config = z.object({
  modelAccounts: z.dict(z.boolean()).default({}).volatile(),
  models: z.dict(z.boolean()).default({}).volatile(),
  mediaModels: z.dict(z.boolean()).default({}).volatile(),
  contextWindows: z.dict(z.number().step(1).min(automaticWindow)).default({}).volatile(),
  compactThreshold: z.number().step(1).min(0).default(0).volatile(),
  skin: z.union(skinChoices).default(appearanceDefaults.skin).volatile(),
  squareCorners: z.boolean().default(appearanceDefaults.squareCorners).volatile(),
})

interface Control {
  models: { get(): Visibility }
  mediaModels: { get(): Visibility }
  contextWindows: { get(): WindowPreferences }
  compactThreshold: { get(): number }
}

declare module '@deepseek-ai/cordis' {
  interface Context { openvulcanControl: Control }
}

export function apply(ctx: Context, config: Control) {
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
  ctx.provide('openvulcanControl', config)
}
