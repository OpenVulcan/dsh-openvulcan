import type { NativeModel } from '../harness/directory.ts'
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

// Mirror RC.1 ModelSelect's provider-default and DeepSeek rules. Never invent an effort id.
// 对齐宿主默认值与 DeepSeek 的关闭档规则，所有提交值都来自当前模型。
export function effortScale(provider: string, reasoning: NativeModel['reasoning'], value: string | undefined, t: Translate) {
  if (!reasoning) return
  const hideOff = provider === 'deepseek-account' || provider === 'deepseek-official'
  const levels: Level[] = []
  if (reasoning.defaultEffort === undefined) levels.push({ name: t('defaultLabel') })
  for (const level of reasoning.efforts) {
    if (hideOff && level.id === 'off' && level.id !== reasoning.defaultEffort) continue
    levels.push({ id: level.id, name: levelName(level.id, t, level.name) })
  }
  const selected = levels.findIndex(l => l.id === (value ?? reasoning.defaultEffort))
  const standard = levels.findIndex(l => l.id === reasoning.defaultEffort)
  if (levels.length < 2 || selected < 0 || standard < 0) return
  return { levels, selected, standard }
}
