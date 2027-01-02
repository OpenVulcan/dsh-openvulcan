import { messageText, type HostEvent } from './host.ts'
import type { State } from './state.ts'
import type { Dispatch } from './cobot-ledger.ts'

export type Outcome = 'complete' | 'partial' | 'blocked' | 'needs_input' | 'failed' | 'unverified'
export type Receipt = { outcome: Outcome; tools: number; failed: number; missing: number; pendingJobs?: number; files: number; seq?: number }
const marker = /^OV_RESULT (blocked|needs_input|failed|partial|unverified)\s*(?:\r?\n|$)/u
export const withoutMarker = (text: string) => text.replace(marker, '').trim() || text
export const deliveryKey = (row: Dispatch) => JSON.stringify([row.taskId, row.messageId, row.goalId])

export function workerReceipt(state: State, row: Dispatch) {
  const saved = state.get<{ key: string; value: Receipt } | undefined>('ovWorker:' + row.sessionId, undefined)
  return saved?.key === deliveryKey(row) ? saved.value : undefined
}

// Keep counts only. Neither tool arguments nor returned files belong in the shared task index.
// 共享任务索引只记录核验计数，工具参数和返回的文件保留在原会话。
export function receipt(events: HostEvent[], answer: string, seq?: number, later: HostEvent[] = []): Receipt {
  const pending = new Set<string>()
  const calls = new Map<string, { event: HostEvent; key: string }>()
  const results = new Set<string>()
  const outstanding = new Set<string>()
  const outputs = new Set<string>()
  const jobs = new Set<string>()
  let unknown = 0, failedJobs = 0
  function observe(event: HostEvent, current: boolean) {
    const { data, type } = event
    if (!data.jobId || event.sourceEventSeqs?.length || typeof event.surfaceOp === 'object') return
    if (type === 'job/registered') {
      if (current) jobs.add(data.jobId)
      else if (jobs.delete(data.jobId)) unknown++
    } else if (type === 'job/settled' && jobs.delete(data.jobId)) {
      // DSH persists the shell exit code in detail, even when the job itself completed.
      // 后台进程的退出码保存在 detail，任务已结束不代表命令成功。
      const exit = /^exit code: (-?\d+)(?:;|$)/i.exec(data.detail ?? '')
      if (data.cause === 'teardown') unknown++
      else if (data.status === 'failed' || data.status === 'killed' || data.cause === 'kill' ||
          (data.exitCode != null && data.exitCode !== 0) || (exit && Number(exit[1]) !== 0)) failedJobs++
      else if (data.status !== 'completed' || data.producerReported === false) unknown++
    }
  }
  let failed = 0, nestedFailure = false
  for (const event of events) {
    if (typeof event.surfaceOp === 'object' || (event.sourceEventSeqs?.length && event.type !== 'tool/result')) continue
    const { data } = event
    if (event.type === 'tool/call' && data.callId) {
      const key = JSON.stringify(['call', data.callId, event.seq, data.step])
      calls.set(data.callId, { event, key })
      pending.add(key)
    }
    observe(event, true)
    const nested = event.type === 'tool/ptc-dispatch'
    const child = 'ptc:' + JSON.stringify([data.rootCallId && calls.get(data.rootCallId)?.key, data.rootCallId, data.subCallId])
    if (event.type === 'tool/ptc-dispatch-start' && data.subCallId && !results.has(child)) pending.add(child)
    if (!nested && event.type !== 'tool/result') continue
    const msg = data.message
    const callId = msg?.toolCallId ?? msg?.source?.callId ?? data.callId
    // Native appends link the result to the exact tool/call seq. Replays and
    // projected results cannot settle a different invocation sharing its id.
    // 宿主原生结果也携带来源序号，只接收与原调用逐一对应的结果。
    const binding = !nested && callId ? calls.get(callId) : undefined
    const call = binding?.event
    const id = nested && data.subCallId ? child : binding?.key ?? JSON.stringify(['other', callId ?? event.seq])
    if (event.sourceEventSeqs?.length && (!call || event.sourceEventSeqs.length !== 1 ||
        event.sourceEventSeqs[0] !== call.seq)) continue
    pending.delete(id)
    if (results.has(id)) continue
    results.add(id)
    const exit = msg?.details?.exitCode ?? data.exitCode
    if (data.error || data.isError || msg?.isError || (exit != null && exit !== 0)) {
      failed++
      if (nested) nestedFailure = true
      continue
    }
    const raw = messageText(nested ? data : msg)
    if (['bash','pwsh'].includes((nested ? data.name : call?.data.name) ?? '') &&
        /\[(?:exit code: (?!0\])-?\d+|exit code: null|timed out after \d+ms|killed by signal: [^\]\r\n]+|stopped: [^\]\r\n]+)\]\s*$/i.test(raw)) {
      failed++
      if (nested) nestedFailure = true
      continue
    }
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
  for (const event of later) {
    if (!jobs.size) break
    observe(event, false)
  }
  const files = outputs.size
  const explicit = marker.exec(answer)?.[1] as Outcome | undefined
  const gap = /(?:没(?:有)?(?:做出来|产出|生成|交付)|no (?:output|file|artifact) was (?:produced|generated|created)|(?:未能|没有|未|无法|不能|尚未|暂未)(?:成功)?(?:生成|完成|交付|创建|提交|获得|执行|通过|保存|取得)|(?:生成|执行|配置校验|任务|提交|请求|验证|构建)失败|(?:could not|unable to|failed to|did not) (?:generate|create|complete|deliver|submit|run)|\b(?:generation|task|build|verification) failed\b)/iu
  const outcome = explicit ?? (!answer || pending.size || jobs.size || unknown ? 'unverified'
    : failedJobs ? 'failed'
    : nestedFailure ? 'partial'
    : gap.test(answer.slice(0, 480)) ? (files ? 'partial' : 'blocked')
    : failed ? (failed === results.size ? 'failed' : 'partial')
    : outstanding.size ? (files ? 'partial' : 'unverified') : 'complete')
  return { outcome, tools: results.size, failed: failed + failedJobs, missing: pending.size + outstanding.size + jobs.size + unknown,
    ...(jobs.size && { pendingJobs: jobs.size }), files, ...(seq !== undefined && { seq }) }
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
