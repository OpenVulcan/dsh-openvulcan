export type UsageOrigin = { bot: string; room: string; run: string; purpose?: 'coord' | 'followup'; task?: string }
export type RequestKind = 'extract' | 'organize' | 'clean' | 'chat'

// Keep only the category in a native session. Never copy room or task IDs into usage statistics.
// 原生会话只保留分类，用量统计无需保存群聊和任务标识。
export function crewUsageKind(room: string, bot: string, task?: string) {
  return task ? 'botTask' : room === bot ? 'botAgent' : 'botGroup'
}
