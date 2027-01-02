const idleGap = 8 * 60 * 60 * 1000
const subjects = [
  /报销|预算|发票|汇率|invoice|finance/i, /视频|图片|生图|插画|海报|video|image|poster/i,
  /新闻|早报|新闻稿|资讯|news|briefing/i, /代码|修复|编译|仓库|部署|bug|repo\b|refactor|code\b/i,
  /旅行|行程|机票|酒店|itinerary|travel/i, /表格|文档|演示文稿|excel|word\b|pdf|ppt/i,
]
function subject(text: string) {
  const topics = subjects.filter(re => re.test(text))
  return topics.length === 1 ? topics[0] : undefined
}

// A time gap alone never changes the chapter. Ambiguous follow-ups keep their exact history.
// 仅有时间间隔不触发分段，语义不明确的追问保留原文。
export function chapter(text: string, previous?: string, at?: number, now = Date.now()) {
  const request = text.trim()
  if (/^\/part(?:\s|$)/i.test(request)) return 'manual'
  if (!at || now - at < idleGap || !previous || !request || request.startsWith('/') ||
      /继续|接着|刚才|之前|上次|上面|这个|那个|此事|刚刚|前面|接下来|然后|原来|上述|基于|接上|同样|刚做|刚写|\b(?:continue|resume|earlier|same|previous|again|that|this|above|it)\b/i.test(request)) return
  if (/^(?:另一个问题|换个话题|新话题|新任务|new (?:topic|task)|separate question)/i.test(request)) return 'topic'
  const topic = subject(request)
  if (topic && subject(previous) && topic !== subject(previous)) return 'topic'
}

// Never trade an in-flight task, approval or outstanding job for a topic change.
// 有未完成任务、审批或后台命令时保留连续上下文。
export function canHandoff(events: readonly { type: string; data: unknown; sourceEventSeqs?: readonly number[]; surfaceOp?: unknown }[], session?: string) {
  const jobs = new Set<string>(), approvals = new Set<string>()
  for (const { type, data, sourceEventSeqs, surfaceOp } of events) {
    if (sourceEventSeqs?.length || typeof surfaceOp === 'object' || !data) continue
    const row = data as { jobId?: string; id?: string; owner?: string }
    if (session && type.startsWith('job/') && row.owner && row.owner !== session) continue
    if (type === 'job/registered' && row.jobId) jobs.add(row.jobId)
    if (type === 'job/settled' && row.jobId) jobs.delete(row.jobId)
    if (type === 'approval/asked' && row.id) approvals.add(row.id)
    if (type === 'approval/decided' && row.id) approvals.delete(row.id)
  }
  return !jobs.size && !approvals.size
}

export function contextStrategy(owner:string, prior:string | undefined, at:number | undefined,
  size:number, budget:number, summaryCap:number, busy:boolean) {
  const split = chapter(owner, prior, at)
  if (split === 'manual') return 'handoff'
  if (busy) return 'continue'
  const savings = size - summaryCap
  if (savings < 1500) return 'continue'
  if (split || (size > budget * .8 && /^(?:新任务|换个话题|new (?:task|topic)\b)/i.test(owner.trim()))) return 'handoff'
  return at && Date.now() - at >= idleGap && size > budget * .75 && savings > budget * .45 ? 'checkpoint' : 'continue'
}
