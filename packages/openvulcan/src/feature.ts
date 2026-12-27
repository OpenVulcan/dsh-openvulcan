import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'

// whileServed tracks active settings sections across hot reloads. The section
// contains no preferences of its own, and exposes no duplicate form.
// 客户端跟随子插件的生效状态，设置值仍由主控持有，不生成重复表单。
export const Config = z.object({}).volatile()

export function exposeFeature(ctx: Context) {
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
}
