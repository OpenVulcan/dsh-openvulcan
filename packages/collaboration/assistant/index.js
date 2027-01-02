import { botReference } from '../../usage/bot-reference.ts'
import { randomUUID } from 'node:crypto'
import { crewUsageKind } from './core/crew-usage.ts'
import { assistantSample } from '../bot-model.ts'
import { assistantRuntime } from './core/index.ts'

export function createRuntime(ctx) {
  const runtime = assistantRuntime(ctx, {
    record(route, time, usage, finished, origin, kind, timing) {
      const record = ctx.get('openvulcanBotUsage')
      if (!record) return
      const sample = assistantSample(route, time, usage, finished, origin, kind)
      if (sample) record(randomUUID(), { ...sample, ...timing })
    },
  })
  return { memory: runtime.memory, get memoryInstalled() { return runtime.memoryInstalled }, bots(child) {
    const bot = runtime.bots(child)
    registerActor(child, bot)
    child.provide('openvulcanBotGuideIds', agent => bot.isCoBot(agent.id) ? [] : bot.delegatedSkillIds(agent))
    child.provide('openvulcanBotCompression', bot.compression)
    child.provide('openvulcanBotBusy', bot.busy)
    child.provide('openvulcanBotOwner', id => bot.isCoBot(id) ? 'cobot' : bot.crewUsage(id)?.bot ?? bot.usageAssignment(id)?.bot)
    return bot.workflowDirectory
  } }
}

function registerActor(ctx, bot) {
  ctx.provide('openvulcanBotActor', (id, message) => {
    if (message.source?.kind === 'cobot-crew-agent') {
      const origin = bot.crewUsage(id)
      return origin && crewUsageKind(origin.room, origin.bot, origin.task)
    }
    if (bot.usageActor(id, message))
      return { kind: 'botTask', ref: botReference(bot.usageAssignment(id)?.run) }
  })
}
