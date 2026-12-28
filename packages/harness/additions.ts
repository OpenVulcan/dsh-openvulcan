import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import type { Addition } from '../accounts/additions.ts'
import { section } from '../core/catalog.ts'
import { fields } from './providers.ts'
import type { Remote } from './settings.ts'

export function addedModels(control: SettingsNamespaceView, service: string): Addition[] {
  const map = fields(control.value) && control.value.additionalModels
  const rows = map && fields(map) && map[service]
  return Array.isArray(rows) ? rows as Addition[] : []
}

// Only write this service's local models. In particular, never materialize a
// copy of the pi-ai catalog, which would displace native per-model overrides.
// 只写入当前入口的自填项，避免将内置清单固化为显式列表，挤掉原生模型覆盖项。
export async function saveAdditions(remote: Remote, control: SettingsNamespaceView, service: string, rows: Addition[]) {
  if (control.ns !== section) throw new Error('Unexpected model settings namespace.')
  const result = await remote.settings.mutate(section,
    [{ op: 'set', path: ['additionalModels', service], value: rows }], control.revision)
  if (!result.ok) throw new Error(result.error.message)
}
