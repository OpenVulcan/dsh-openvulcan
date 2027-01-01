import { visibleMedia } from './capabilities.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Extension } from '../toolbox/index.ts'
import { mediaAccountChoice, mediaDefaults } from './access.ts'
import { capabilities, type HideExternalVision } from './capabilities.ts'
import type { MediaModel, MediaProvider } from './catalog.ts'
import { operations, type Operation } from './manifest.ts'
import { miniMaxTools } from './minimax.ts'
import { aiSelected, needsAiSelection } from './selection.ts'

type Target = { service: 'web' }
  | { tool: 'image_gen' | 'video_gen' | 'speech_gen' | 'media_read' | 'media_run'; route?: string }
export type MediaChoice = Target & {
  unverified?: boolean
  resolutions?: string[]
  action: Operation; provider: string; model: string; name: string; default: boolean; billing?: MediaModel['billing']
}

function target(id: string, model: MediaModel): Target {
  if (model.local) return { tool: 'media_run', route: model.local.id }
  const action = model.operation ?? 'image_gen'
  if (action === 'search' || action === 'fetch') return { service: 'web' }
  if (id === 'openai') return { tool: 'image_gen' }
  if (id === 'minimax' || id === 'minimax-cn') {
    if (action === 'image_gen' || action === 'video_gen' || action === 'speech' || action === 'vision') {
      return { tool: miniMaxTools[action] }
    }
  }
  return { tool: 'media_run' }
}

export function actionFilter(params: Record<string, unknown>) {
  const action = operations.find(id => id === params.action)
  if (Object.keys(params).some(key => key !== 'action') || (params.action !== undefined && !action)) {
    throw new Error('Expected optional action from ' + operations.join(', ') + '.')
  }
  return action
}

// Keep skill loading and explicit discovery on the same live selection, without account credentials.
// 技能加载和显式查询读取同一份实时选择，不向模型提供账号凭据。
export function selectedMedia(ctx: Context, providers: MediaProvider[], action?: Operation): MediaChoice[] {
  const excluded = ctx.openvulcanControl.mediaExcluded.get()
  const preferences = ctx.openvulcanControl.mediaPreferences.get()
  const defaults = mediaDefaults(ctx)
  const result: MediaChoice[] = []
  for (const { id, models } of providers) {
    for (const model of models) {
      const kind = model.operation ?? 'image_gen'
      if (model.unavailable || (action && kind !== action)) continue
      // Microphone services cannot transcribe attached files through media_run.
      // 仅供麦克风听写的服务不能作为文件转写工具提供给模型。
      if (kind === 'transcribe' && !needsAiSelection(id, kind, model.local)) continue
      if (needsAiSelection(id, kind, model.local)) {
        if (!aiSelected(model.key, kind, excluded, preferences)) continue
        const chosen = mediaAccountChoice(ctx, model.key)
        if (chosen && !model.accounts?.some(a => a.account === chosen)) continue
      }
      result.push({ action: kind, provider: id, model: model.id, name: model.name,
        default: defaults[kind] === model.key, ...((kind === 'video_gen' || model.generation) && model.billing && { billing: model.billing }),
        ...(model.generation && { resolutions: model.generation.resolutions }),
        ...(model.unverified && { unverified: true }),
        ...target(id, model) })
    }
  }
  return result
}

// Discovery can refresh account entitlements but never submits a generation request.
// 查询可刷新账号授权范围，不发起生成请求。
export function mediaList(ctx: Context, list: () => Promise<MediaProvider[]>, hideExternalVision: HideExternalVision): Extension {
  function readOnly(): never { throw new Error('Use media_list with type help only.') }
  return {
    name: 'media_list',
    skill: {
      name: 'openvulcan-media-list',
      description: 'List selected external models and services when asked about available capabilities or defaults across tasks.',
      content: [
        'Call vulcan_tools_call with name media_list, type help and params {} or {action} for one capability.',
        'Use the requested model or the matching default. Do not substitute another model or account without permission.',
        'For execution load the matching capability skill. It lists current defaults, tools and native Harness services.',
      ].join('\n'),
    },
    async available() { return true },
    async help(params, _policy, exec) {
      const action = actionFilter(params)
      const actions = operations.filter(id => !hideExternalVision(exec?.agent, id))
      const models = selectedMedia(ctx, await list(), action).filter(row => actions.includes(row.action) && visibleMedia(ctx, exec?.agent, row))
      const skills = Object.fromEntries(models.map(row => [row.action, capabilities[row.action].name]))
      return { actions, skills, models }
    },
    preview: readOnly,
    async run() { return readOnly() },
  }
}
