import { messageText, type HostEvent } from './host.ts'
import type { State } from './state.ts'
import type { Dispatch } from './cobot-ledger.ts'

export type Outcome = 'complete' | 'partial' | 'blocked' | 'needs_input' | 'failed' | 'unverified'
export type Receipt = { outcome: Outcome; tools: number; failed: number; missing: number; files: number; seq?: number }
const marker = /^OV_RESULT (blocked|needs_input|failed|partial|unverified)\s*(?:\r?\n|$)/u
export const withoutMarker = (text: string) => text.replace(marker, '').trim() || text
export const deliveryKey = (row: Dispatch) => JSON.stringify([row.taskId, row.messageId, row.goalId])

export function workerReceipt(state: State, row: Dispatch) {
  const saved = state.get<{ key: string; value: Receipt } | undefined>('ovWorker:' + row.sessionId, undefined)
  return saved?.key === deliveryKey(row) ? saved.value : undefined
}

// Keep counts only. Neither tool arguments nor returned files belong in the shared task index.
// 共享任务索引只记录核验计数，工具参数和返回的文件保留在原会话。
export function receipt(events: HostEvent[], answer: string, seq?: number): Receipt {
  const pending = new Set<string>()
  const results = new Set<string>()
  const outstanding = new Set<string>()
  const outputs = new Set<string>()
  let failed = 0
  for (const event of events) {
    if (typeof event.surfaceOp === 'object' || event.sourceEventSeqs?.length) continue
    const { data } = event
    if (event.type === 'tool/call' && data.callId) pending.add(data.callId)
    if (event.type !== 'tool/result') continue
    const msg = data.message
    const id = msg?.toolCallId ?? msg?.source?.callId ?? data.callId ?? 'seq:' + event.seq
    pending.delete(id)
    if (results.has(id)) continue
    results.add(id)
    if (data.error || msg?.isError) { failed++; continue }
    const raw = msg && messageText(msg)
    if (!raw || raw.length > 65536 || !raw.trimStart().startsWith('{')) continue
    try {
      const value = JSON.parse(raw)
      if (value.ok === false || value.success === false || /^(?:fail(?:ed)?|error|cancelled)$/i.test(value.status) ||
          (Number.isInteger(value.exitCode) && value.exitCode !== 0)) { failed++; continue }
      // Catalog media and MiniMax have separate delivery contracts. A different file cannot settle this job.
      // 目录媒体和 MiniMax 的文件回执不同，必须按原任务核销，不能用其他产物抵扣。
      const file = typeof value.output === 'string' && Number.isSafeInteger(value.bytes) && value.bytes > 0 ? value.output :
        typeof value.path === 'string' && /^(?:image|audio|video)\//.test(value.mimeType) ? value.path : undefined
      if (file) outputs.add(file)
      if (value.task_id && value.model) {
        const key = JSON.stringify([value.provider, value.account, value.model, value.task_id])
        if (file || value.result != null) outstanding.delete(key)
        else outstanding.add(key)
      }
    } catch { /* Plain tool text can start with a brace. */ }
  }
  const files = outputs.size
  const explicit = marker.exec(answer)?.[1] as Outcome | undefined
  const gap = /(?:未能|没有|未|无法|不能|尚未|暂未)(?:成功)?(?:生成|完成|交付|创建|提交|获得|执行|通过|保存|取得)|(?:生成|执行|配置校验|任务|提交|请求|验证|构建)失败|(?:could not|unable to|failed to|did not) (?:generate|create|complete|deliver|submit|run)|\b(?:generation|task|build|verification) failed\b/iu
  const outcome = explicit ?? (!answer || pending.size ? 'unverified'
    : gap.test(answer.slice(0, 480)) ? (files ? 'partial' : 'blocked')
    : failed ? (failed === results.size ? 'failed' : 'partial')
    : outstanding.size ? (files ? 'partial' : 'unverified') : 'complete')
  return { outcome, tools: results.size, failed, missing: pending.size + outstanding.size, files, ...(seq !== undefined && { seq }) }
}

// Require two consistent observations. An idle controller alone cannot rule out a pending handoff.
// 宿主空闲不代表派发丢失，必须连续核对同一次派发和日志位置。
export function idleWatch() {
  const samples = new Map<string, { key: string; at: number }>()
  return (row: Dispatch, ready: boolean, cursor: number | undefined, now = Date.now()) => {
    const key = deliveryKey(row) + ':' + cursor
    const prior = samples.get(row.sessionId)
    if (!ready || cursor == null || !['queued', 'running', 'waiting'].includes(row.status)) {
      samples.delete(row.sessionId)
    } else if (prior?.key !== key) samples.set(row.sessionId, { key, at: now })
    else if (now - prior.at >= 15_000) {
      samples.delete(row.sessionId)
      return true
    }
    return false
  }
}

export function projectStatus(status: string, evidence?: Receipt) {
  if (status !== 'complete' || !evidence || evidence.outcome === 'complete') return status
  return evidence.outcome === 'failed' ? 'failed' : 'ended'
}
