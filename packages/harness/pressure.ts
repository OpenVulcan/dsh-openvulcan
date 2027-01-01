import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-subagent'
import type { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import { afterCompression, currentThreshold, hostPressure, type CompressionSample } from '../core/thresholds.ts'
import { planId } from '../provider-chatgpt/contracts.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    openvulcanBotCompression: (session: string, provider: string, model: string) => CompressionSample | undefined
  }
}

type Session = Parameters<TokenMeter['measure']>[0]

export function sessionLimit(ctx: Context, session: string, route: string, window?: number) {
  const control = ctx.openvulcanControl
  return currentThreshold({
    thresholdDefaults: control.thresholdDefaults.get(), thresholdSessions: control.thresholdSessions.get(),
  }, session, route, window)
}

export function installPressure(ctx: Context, service: (provider: string) => string) {
  ctx.inject(['tokenMeter', 'agentPresets'], child => {
    const last = new WeakMap<Session, number>()
    child.on('agent/pre-step', async ({ agent, modelSelection, signal }, next) => {
      const session = agent.session
      const { provider, model } = modelSelection
      const base = service(provider)
      // ChatGPT already requests inline compaction. Never send a second summary for that route.
      // ChatGPT 已在请求内压缩，不再为同一路由发送额外摘要请求。
      const route = base + '/' + model
      const control = child.openvulcanControl
      const saved = control.thresholdSessions.get()[session.id]
      if (signal.aborted || base === planId || !session.requestHeader()) return next()
      try {
        const sample = session.header?.agentPreset === 'openvulcan-assistant'
          ? child.get('openvulcanBotCompression')?.(session.id, provider, model) : undefined
        if (!sample && !control.thresholdDefaults.get()[route] && !(saved?.route === route && saved.tokens)) return next()
        const info = await child.llm.resolveModelInfo(provider, model, signal)
        const window = info.context?.contextWindow
        const preset = sessionLimit(child, session.id, route, window)
        const automatic = window ? Math.floor(hostPressure(window)) : 0
        const adaptive = window && sample ? afterCompression(automatic, window, sample) : 0
        const limit = preset || (adaptive < automatic ? adaptive : 0)
        const meter = limit && child.tokenMeter.measure(session)
        if (meter && meter.totalTokens >= limit) {
          const messages = session.deriveMessages()
          const first = messages.findIndex(m => m.role === 'user')
          const start = meter.nodes[first]?.seq
          // Only summarize through a settled answer or a tool result the model has already seen.
          // 仅压缩到已完成的答复或模型已读的工具结果，保留当前调用与尚未读取的结果。
          if (messages.length === meter.nodes.length && start != null && toolPairingBalancedBefore(session, start)) {
            let answered = false
            for (let i = messages.length - 1; i > first; i--) {
              const message = messages[i]!
              if (message.role === 'assistant') answered = true
              else if (!answered || message.role !== 'tool') continue
              const end = meter.nodes[i]!.seq
              // A freshly appended checkpoint precedes its surviving tail on the surface.
              // 新检查点的序号晚于保留的旧尾部，等出现新答复再压缩，避免与宿主重复。
              if (end <= start || end === last.get(session)) break
              if (!toolPairingBalancedAfter(session, end)) continue
              const engine = child.agentPresets.serviceFor(agent, 'compaction')
              if (!engine) break
              last.set(session, end)
              await engine.compactRegion(start, end, agent, signal)
              break
            }
          }
        }
      } catch {
        signal.throwIfAborted()
        child.logger.warn('Optional context compaction failed. Continuing with the original budget.')
      }
      return next()
    })
  })
}
