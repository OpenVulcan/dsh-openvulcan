import type { Directory, NativeModel } from '../harness/directory.ts'
import type { Translate } from './locales.ts'

export interface Level { id?: string; name: string }

const names = new Map<string, Parameters<Translate>[0]>([
  ['off', 'effortOff'], ['none', 'effortOff'], ['minimal', 'effortMinimal'], ['low', 'effortLow'],
  ['medium', 'effortMedium'], ['high', 'effortHigh'], ['xhigh', 'effortXhigh'], ['max', 'effortMax'],
])

export function levelName(level: string, t: Translate, fallback = level) {
  const key = names.get(level)
  return key ? t(key) : fallback
}

type Selection = Directory['default']
type Defaults = Readonly<Record<string, string>>

export function savedLevel(target: Selection, reasoning: NativeModel['reasoning'], defaults?: Defaults,
  host?: Selection) {
  const id = defaults?.[target.provider + '/' + target.model] ??
    (host?.provider === target.provider && host.model === target.model ? host.reasoningEffort : undefined)
  return reasoning?.efforts.some(e => e.id === id) ? id : undefined
}

// Submit a concrete effort through the host so the session, caption and request agree.
// 通过宿主提交实际档位，让会话记录、选择器文案与模型请求一致。
export function withSwitchLevel(input: Selection, current: Selection | null, groups: Directory['groups'],
  defaults?: Defaults, host?: Selection): Selection {
  if (current?.provider === input.provider && current.model === input.model) return input
  const model = groups.find(group => group.id === input.provider)?.models.find(m => m.id === input.model)
  const level = savedLevel(input, model?.reasoning, defaults, host)
  if (!level || (input.reasoningEffort !== undefined && input.reasoningEffort !== model?.reasoning?.defaultEffort)) return input
  return { ...input, reasoningEffort: level }
}

// Mirror RC.1 ModelSelect's provider-default and DeepSeek rules. Never invent an effort id.
// 对齐宿主默认值与 DeepSeek 的关闭档规则，所有提交值都来自当前模型。
export function effortScale(provider: string, reasoning: NativeModel['reasoning'], value: string | undefined, t: Translate, saved?: string) {
  if (!reasoning) return
  const hideOff = provider === 'deepseek-account' || provider === 'deepseek-official'
  const levels: Level[] = []
  const preferred = saved ?? reasoning.defaultEffort
  if (reasoning.defaultEffort === undefined && (saved === undefined || value === undefined)) levels.push({ name: t('automatic') })
  for (const level of reasoning.efforts) {
    if (hideOff && level.id === 'off' && level.id !== reasoning.defaultEffort && level.id !== saved) continue
    levels.push({ id: level.id, name: levelName(level.id, t, level.name) })
  }
  const selected = levels.findIndex(l => l.id === (value ?? reasoning.defaultEffort))
  const standard = levels.findIndex(l => l.id === preferred)
  if (levels.length < 2 || selected < 0 || standard < 0) return
  return { levels, selected, standard }
}
