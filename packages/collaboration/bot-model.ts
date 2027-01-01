import { randomUUID } from 'node:crypto'
import {
  BlockAssembler,
  createToolResultMessage,
  createUserMessage,
  type ImageBlock,
  type GenerateOptions,
  type LlmCallConfig,
} from '@deepseek-ai/dsh-llm'
import type { Context } from '@deepseek-ai/cordis'
import { botReference } from '../usage/bot-reference.ts'
import { crewUsageKind, type RequestKind, type UsageOrigin } from './assistant/core/crew-usage.ts'
import { reportedUsage } from '../detection/metrics.ts'
import type { SampleUsage } from '../detection/contracts.ts'
import type { Sample } from '../usage/prices.ts'
import { recordedTier } from '../usage/service-tier.ts'
import type { Route } from './contracts.ts'
import { check, object, Rejected, type Input } from './board.ts'

export interface Ask {
  route: Route
  system: string
  images?: ImageBlock[]
  input: string
  signal: AbortSignal
  tools?: GenerateOptions['tools']
  invoke?(args: Input, callId: string): Promise<unknown>
  replayed?(callId: string): void
  needsDecision?(): boolean
  check(): void
  preview?(text: string): void
  usage?(row?: Sample): void
}
export type Model = (args: Ask) => Promise<string>
export const botLimits = { output: 32768, calls: 16, batch: 12, timeout: 120_000, results: 48000 }

export function assistantSample(route: Route, time: number, usage: SampleUsage | undefined, finished: boolean,
  origin: UsageOrigin | undefined, kind: RequestKind): Sample | undefined {
  const sample = botSample(route, time, usage, finished)
  if (!sample) return
  if (kind !== 'chat') {
    delete sample.botKind
    sample.source = 'memory'
  } else if (origin && origin.bot !== 'system') {
    sample.botKind = origin.task ? 'botTask' : origin.purpose === 'followup' ? 'botAutomation'
      : origin.bot === 'cobot' ? 'botMain' : crewUsageKind(origin.room, origin.bot)
    sample.botRef = botReference(origin.run)
  }
  return sample
}

export function botSample(route: Route, time: number, usage: SampleUsage | undefined, finished: boolean): Sample | undefined {
  const u = usage && reportedUsage(usage)
  if (!u?.totalTokens) return
  return {
    source: 'collaboration', botKind: 'botService',
    time,
    provider: route.provider,
    model: route.model,
    effort: route.reasoningEffort,
    serviceTier: recordedTier(usage),
    input: u.inputTokens,
    output: u.outputTokens,
    read: u.cacheReadTokens ?? 0,
    write: u.cacheWriteTokens ?? 0,
    total: u.totalTokens,
    attempt: !finished,
  }
}

// Keep the DSH adapter's native replay envelopes. Never persist thoughts or tool arguments in the chat.
// 保留宿主原生工具重放信息，思考内容和工具参数不写入聊天记录。
export function botModel(llm: Pick<Context['llm'], 'prepareCall'>, record: (id: string, row: Sample) => void): Model {
  return async (request) => {
    const { route, system, input, tools, invoke } = request
    const messages: GenerateOptions['messages'] = [
      createUserMessage({
        source: { kind: 'user' },
        content: [{ type: 'text', text: input }, ...(request.images ?? [])],
      }),
    ]
    const processed = new Set<string>()
    const delivered: string[] = []
    let reminded = false
    let used = 0
    for (let i = 0; i < botLimits.calls; i++) {
      const final = i === botLimits.calls - 1 || used >= botLimits.results
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(botLimits.timeout)])
      signal.throwIfAborted()
      request.check()
      const prepared = await llm.prepareCall(
        { ...route, reasoningEffort: route.reasoningEffort as LlmCallConfig['reasoningEffort'] },
        signal
      )
      signal.throwIfAborted()
      request.check()
      check(prepared.config.provider === route.provider && prepared.config.model === route.model, 'route')
      const assembler = new BlockAssembler()
      const time = Date.now()
      let text = '',
        finished = false
      try {
        for await (const chunk of prepared.stream({
          ...prepared.config,
          system,
          messages: [...messages],
          ...(!final && tools?.length ? { tools } : {}),
          signal,
        })) {
          signal.throwIfAborted()
          assembler.push(chunk)
          if (chunk.type === 'text-delta') {
            text += chunk.text
            check(text.length <= botLimits.output, 'large')
            request.preview?.(text)
          }
          if (chunk.type === 'finish') finished = chunk.reason.kind === 'stop' || chunk.reason.kind === 'tool-calls'
        }
      } finally {
        const row = botSample(prepared.config, time, assembler.usage, finished)
        if (row) record(randomUUID(), row)
        request.usage?.(row)
      }
      request.signal.throwIfAborted()
      check(finished, 'turn')
      for (const id of delivered.splice(0)) request.replayed?.(id)
      const blocks = assembler.blocks()
      const calls = blocks.filter((b) => b.type === 'tool-call')
      if (!calls.length) {
        const reply = blocks
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('')
          .trim()
        check(assembler.finish.kind === 'stop' && reply && reply.length <= botLimits.output, 'turn')
        if (!final && !reminded && request.needsDecision?.()) {
          reminded = true
          messages.push(
            assembler.message({ provider: route.provider, model: route.model, replayState: assembler.replayState }),
            createUserMessage({
              source: { kind: 'user' },
              content: [{ type: 'text', text: 'Resolve the pending worker reports with the team tool. Accept only verified results, continue incomplete work or block with the specific issue. Do not repeat completed work.' }],
            })
          )
          request.preview?.('')
          continue
        }
        return reply
      }
      check(
        !final &&
          invoke &&
          assembler.finish.kind === 'tool-calls' &&
          calls.length <= botLimits.batch &&
          calls.every((c) => c.id && !processed.has(c.id)) &&
          calls.reduce((size, c) => size + c.arguments.length, 0) <= botLimits.results - used &&
          new Set(calls.map((c) => c.id)).size === calls.length,
        'turn'
      )
      messages.push(
        assembler.message({ provider: route.provider, model: route.model, replayState: assembler.replayState })
      )
      request.preview?.('')
      for (const call of calls) {
        request.signal.throwIfAborted()
        request.check()
        processed.add(call.id)
        used += call.arguments.length
        let isError = false,
          result = ''
        try {
          check(
            call.id && tools?.some((tool) => tool.name === call.name) && call.arguments.length <= botLimits.results
          )
          check(used < botLimits.results, 'budget')
          const value = await invoke(object(JSON.parse(call.arguments)), call.id)
          result = JSON.stringify(value)
          if (result.length > botLimits.results - used) {
            result = JSON.stringify({
              truncated: true,
              excerpt: result.slice(0, Math.floor((botLimits.results - used) / 2)),
            })
            used = botLimits.results
          } else delivered.push(call.id)
        } catch (e) {
          isError = true
          result = JSON.stringify({ error: e instanceof Rejected ? e.message : 'invalid' })
        }
        used += result.length
        messages.push(
          createToolResultMessage({ callId: call.id, isError, content: [{ type: 'text', text: result }] })
        )
      }
    }
    throw new Rejected('budget')
  }
}
