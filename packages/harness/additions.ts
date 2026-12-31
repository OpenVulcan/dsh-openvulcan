import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import type { Addition } from '../accounts/additions.ts'
import { section } from '../core/catalog.ts'
import { fields, type Fields } from './providers.ts'
import type { Remote } from './settings.ts'

export type AdditionSettings = { id: string; value?: Fields | false; forceAdaptiveThinking?: boolean }

export function addedModels(control: SettingsNamespaceView, service: string): Addition[] {
  const map = fields(control.value) && control.value.additionalModels
  const rows = map && fields(map) && map[service]
  return Array.isArray(rows) ? rows as Addition[] : []
}

// Only write this service's local models. In particular, never materialize a
// copy of the pi-ai catalog, which would displace native per-model overrides.
// 只写入当前入口的自填项，避免将内置清单固化为显式列表，挤掉原生模型覆盖项。
export async function saveAdditions(remote: Remote, control: SettingsNamespaceView, service: string, rows: Addition[],
  effort?: AdditionSettings) {
  if (control.ns !== section) throw new Error('Unexpected model settings namespace.')
  const ops: SettingsPathOpView[] = [{ op: 'set', path: ['additionalModels', service], value: rows }]
  const model = effort && rows.find(r => r.id === effort.id)
  if (model && effort) {
    const path = ['serviceLimits', service + '/' + model.id]
    if (effort.value !== undefined) ops.push({ op: 'set', path: [...path, 'reasoningEfforts'], value: effort.value })
    if (model.api === 'anthropic-messages' && effort.forceAdaptiveThinking !== undefined) {
      ops.push({ op: 'set', path: [...path, 'forceAdaptiveThinking'], value: effort.forceAdaptiveThinking })
    }
  }
  const result = await remote.settings.mutate(section, ops, control.revision)
  if (!result.ok) throw new Error(result.error.message)
}
