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
