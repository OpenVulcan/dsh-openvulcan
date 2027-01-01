import type {} from '@deepseek-ai/dsh-settings'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Context } from '@deepseek-ai/cordis'
import { createRuntime } from '../../collaboration/assistant/index.js'
import { installToolbox } from '../../toolbox/index.ts'
import { installDeletionBridge } from '../../archive/session-deletion.ts'
import { initialNodes, type SessionNode } from '../../core/thresholds.ts'
import z from '@deepseek-ai/schemastery'
import { serviceLevels, type ServiceLimit } from '../../accounts/contracts.ts'
import type { Addition } from '../../accounts/additions.ts'
import type { Visibility } from '../../core/catalog.ts'
import { automaticWindow, type WindowPreferences } from '../../provider-chatgpt/windows.ts'
import { speedTiers, type SpeedPreference } from '../../provider-chatgpt/contracts.ts'
import { appearanceDefaults, readingWidths, skinChoices } from '../../theme/options.ts'
import { initialLayout } from '../../project-groups/layout.ts'

// This stable namespace owns the existing profile, even when a feature is disabled.
// 主控保留旧配置的命名空间，停用子插件不会清空模型选择和外观。
const tokens = z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER)
export const Config = z.object({
  additionalModels: z.dict(z.array(z.object({
    id: z.string().required(), name: z.string().required(), api: z.string().required(),
    contextWindow: tokens.required(), maxTokens: tokens, image: z.boolean().default(false),
  }))).default({}).volatile(),
  serviceLimits: z.dict(z.object({
    contextWindow: tokens, maxTokens: tokens,
    forceAdaptiveThinking: z.boolean(),
    reasoningEfforts: z.union([z.const(false), z.dict(z.union([z.string(), z.const(null)]), z.union(serviceLevels))]),
  })).default({}).volatile(),
  thresholdNodes: z.array(tokens).default(initialNodes).volatile(),
  reasoningDefaults: z.dict(z.string()).default({}).volatile(),
  thresholdDefaults: z.dict(tokens).default({}).volatile(),
  thresholdSessions: z.dict(z.object({ route: z.string().required(), tokens: z.number().step(1).min(0).max(Number.MAX_SAFE_INTEGER).required() })).default({}).volatile(),
  providerOrder: z.array(z.string()).default([]).volatile(),
  selectorServices: z.dict(z.boolean()).default({}).volatile(),
  modelAccounts: z.dict(z.boolean()).default({}).volatile(),
  models: z.dict(z.boolean()).default({}).volatile(),
  mediaManifest: z.string().default('').volatile(),
  mediaPreferences: z.dict(z.string()).default({}).volatile(),
  mediaExcluded: z.dict(z.boolean()).default({}).volatile(),
  mediaAccountChoices: z.dict(z.string()).default({}).volatile(),
  nativeAudio: z.dict(z.boolean()).default({}).volatile(),
  nativePdf: z.dict(z.boolean()).default({}).volatile(),
  nativeVideo: z.dict(z.boolean()).default({}).volatile(),
  utilityModels: z.dict(z.object({
    provider: z.string().required(), account: z.string().required(), model: z.string().required(),
  })).default({}).volatile(),
  // Accept old profiles, but never use the old entry/model switches for discovery or execution.
  // 兼容旧配置。可用性和调用均不再读取两层媒体开关。
  mediaEntries: z.dict(z.boolean()).default({}).volatile(),
  mediaModels: z.dict(z.boolean()).default({}).volatile(),
  contextWindows: z.dict(z.number().step(1).min(automaticWindow)).default({}).volatile(),
  responseSpeeds: z.dict(z.object({
    owner: z.string().required(), tier: z.union([...speedTiers]).required(),
  })).default({}).volatile(),
  compactThreshold: z.number().step(1).min(0).default(0).volatile(),
  skin: z.union(skinChoices).default(appearanceDefaults.skin).volatile(),
  readingWidth: z.union(readingWidths).default(appearanceDefaults.readingWidth).volatile(),
  squareCorners: z.boolean().default(appearanceDefaults.squareCorners).volatile(),
  projectGrouping: z.boolean().default(false).volatile(),
  projectGroupLayout: z.object({
    groups: z.array(z.object({ id: z.string().required(), name: z.string().required(), projects: z.array(z.string()).required() })).required(),
    pins: z.array(z.string()).required(),
  }).default(initialLayout).volatile(),
})

interface Control {
  additionalModels: { get(): Record<string, Addition[]> }
  thresholdDefaults: { get(): Record<string, number> }
  thresholdSessions: { get(): Record<string, SessionNode> }
  serviceLimits: { get(): Record<string, ServiceLimit> }
  models: { get(): Visibility }
  selectorServices: { get(): Visibility }
  modelAccounts: { get(): Visibility }
  mediaPreferences: { get(): Readonly<Record<string, string>> }
  mediaExcluded: { get(): Visibility }
  mediaAccountChoices: { get(): Readonly<Record<string, string>> }
  nativeAudio: { get(): Visibility }
  nativePdf: { get(): Visibility }
  nativeVideo: { get(): Visibility }
  utilityModels: { get(): Readonly<Record<string, import('../../media/utilities.ts').UtilityTarget>> }
  contextWindows: { get(): WindowPreferences }
  responseSpeeds: { get(): Record<string, SpeedPreference> }
  compactThreshold: { get(): number }
}

declare module '@deepseek-ai/cordis' {
  interface Context { openvulcanControl: Control }
  interface Events {
    'openvulcan/media-updated'(): void
    'openvulcan/models-updated'(): void
  }
}

export function apply(ctx: Context, config: Control) {
  ctx.inject(['workspaceRegistry','sessionPersistence'], installDeletionBridge)
  ctx.inject(['settings'], child => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
  // Loader notifications only reach the plugin that owns the volatile fields.
  // 加载器只通知配置所属的主控，子插件需要在值已经生效后刷新。
  ctx.on('loader/volatile-update', paths => {
    if (paths.some(([key]) => key === 'models' || key === 'modelAccounts' || key === 'selectorServices' ||
      key === 'additionalModels' || key === 'serviceLimits' || key === 'nativeAudio' || key === 'nativePdf' || key === 'nativeVideo')) {
      ctx.emit('openvulcan/models-updated')
    }
    if (paths.some(([key]) => key === 'modelAccounts' || key === 'mediaManifest' || key === 'mediaPreferences' ||
      key === 'mediaExcluded' || key === 'mediaAccountChoices')) {
      ctx.emit('openvulcan/media-updated')
    }
  })
  ctx.inject(['workspaceRegistry','sessionPersistence','connection','workingDirectory','llm','agents',
    'sessions','tools','sessionController','systemPrompt'], host => {
    host.provide('openvulcanAssistantRuntime', createRuntime(host))
  })
  ctx.provide('openvulcanToolbox', installToolbox(ctx))
  ctx.provide('openvulcanControl', config)
}
