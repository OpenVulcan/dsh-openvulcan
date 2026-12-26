import type { Context } from '@deepseek-ai/cordis'
import { CompactionId, compactCheckpointSource, toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Message, MessageSourceMap } from '@deepseek-ai/dsh-llm/types'
import type {} from '@deepseek-ai/dsh-subagent'
import type { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { inlineFor, prefixKey } from './checkpoint.ts'
import { planId } from './contracts.ts'

type Session = Parameters<TokenMeter['measure']>[0]
const excerptSources = new Set<keyof MessageSourceMap>(['user', 'compact-checkpoint', 'agent-message', 'subagent-settled'])

// An inline response contains no portable summary. Keep bounded dialogue excerpts
// for other accounts and providers. Never expose encrypted output as user text.
// 普通响应没有单独的文字摘要，跨账号或切换供应商时仅保留有限的对话摘录。
function excerpts(messages: readonly Message[]) {
  const lines: string[] = []
  let remaining = 8192
  for (let i = messages.length - 1; i >= 0 && remaining > 0; i--) {
    const message = messages[i]!
    if (message.role !== 'assistant' && message.role !== 'user') continue
    if (message.role === 'user' && !excerptSources.has(message.source.kind)) continue
    const text = message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    if (!text) continue
    const cap = Math.min(remaining, 2048)
    const excerpt = text.length <= cap ? text : text.slice(0, Math.ceil(cap / 2)) + ' […] ' + text.slice(text.length - Math.floor(cap / 2))
    const line = message.role + ': ' + excerpt
    lines.unshift(line)
    remaining -= line.length
  }
  return 'Earlier context was compacted by ChatGPT. Recent dialogue excerpts (incomplete):\n' + lines.join('\n')
}

export function publishInline(session: Session, meter: TokenMeter, subject: string, turn: number, provider: string = planId) {
  const messages = session.deriveMessages()
  const index = messages.findLastIndex(m => m.role === 'assistant')
  const assistant = messages[index]
  if (assistant?.role !== 'assistant') return
  const state = inlineFor(assistant, subject, provider)
  if (!state || index < 1 || prefixKey(messages.slice(0, index)) !== state.prefix) return
  const first = messages[0]?.role === 'system' ? 1 : 0
  const { nodes } = meter.measure(session)
  if (first >= index || nodes.length !== messages.length) return
  const span = nodes.slice(first, index)
  const start = span[0]!.seq
  const end = span[span.length - 1]!.seq
  const event = session.eventAt(nodes[index]!.seq)
  if (event?.type !== 'assistant/message' || event.data.interrupted ||
      !toolPairingBalancedBefore(session, start) || !toolPairingBalancedAfter(session, end)) return

  const compactionId = CompactionId(state.id)
  const lifecycle = { compactionId, turn }
  const summary = [{ type: 'text' as const, text: excerpts(messages.slice(first, index)) }]
  const checkpoint = createUserMessage({ source: compactCheckpointSource(compactionId), content: summary })
  const shadowedSeqs = span.map(node => node.seq)
  const shadowedTokenCount = span.reduce((total, node) => total + node.heuristicTokens, 0)
  // DSH requires the pricing event immediately before its replacement. No async
  // work or extra usage record here: the assistant owns this one inference call.
  // 计价事件与替换必须相邻。推理用量已随助手消息保存，此处不可再次记账。
  const opened = session.append('compaction/start', lifecycle)
  try {
    const priced = session.append('compaction/summary', {
      compactionId, summary, shadowedRange: { start, end }, shadowedSeqs, shadowedTokenCount,
      provider, model: assistant.source.model,
    })
    session.append('user/message', checkpoint, {
      surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
      sourceEventSeqs: [opened.seq, priced.seq, ...shadowedSeqs],
    })
  } catch (error) {
    session.append('compaction/end', { ...lifecycle, error: 'Could not commit ChatGPT compaction.' })
    throw error
  }
  session.append('compaction/end', lifecycle)
}

export function installInline(ctx: Context, subject: (route: string) => string | undefined) {
  ctx.inject(['tokenMeter'], child => {
    const settle = (session: Session, turn: number, signal: AbortSignal) => {
      const provider = session.requestHeader()?.config.provider
      const account = provider && subject(provider)
      if (!signal.aborted && provider && account) {
        publishInline(session, child.tokenMeter, account, turn, provider)
      }
    }
    // Only settled assistant messages own a checkpoint. Run before DSH evaluates
    // pressure and also when the final reply has no subsequent tool step.
    // 只处理已提交的回复。在宿主判断压力前执行，并覆盖没有后续工具步骤的最终回复。
    child.on('agent/pre-step', async ({ agent, turn, signal, modelSelection }, next) => {
      if (subject(modelSelection.provider)) settle(agent.session, turn, signal)
      return next()
    }, { prepend: true })
    child.on('agent/turn-stopping', ({ agent, turn, signal }) => settle(agent.session, turn, signal))
  })
}
