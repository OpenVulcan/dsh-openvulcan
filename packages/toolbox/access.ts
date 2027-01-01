import type { Context } from '@deepseek-ai/cordis'

declare module '@deepseek-ai/cordis' {
  interface Context {
    openvulcanBotOwner: (id: string) => string | undefined
    openvulcanBotAccess: { tool?(room: string, name: string): boolean; allows(scope: object, key: string): boolean }
  }
}

// Only an active delegated session has an additional policy. Keep DSH permissions in force.
// 仅派发中的会话叠加 Bot 限制，宿主权限始终生效。
export function callAllowed(ctx: Context, scope: object | undefined, key: string) {
  return !scope || ctx?.get?.('openvulcanBotAccess')?.allows(scope, key) !== false
}
