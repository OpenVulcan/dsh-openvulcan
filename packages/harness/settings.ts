import type { SettingsDescribeValue, SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { isEnabled, section, type Visibility } from '../core/catalog.ts'

type Result<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } }

export interface Remote {
  settings: {
    describe(): Promise<Result<SettingsDescribeValue>>
    mutate(ns: string, changes: SettingsPathOpView[], expectedRevision: number): Promise<Result<SettingsNamespaceView>>
  }
  $on(event: 'settings/document-updated', listener: (ns: string) => void): () => void
}

export interface Snapshot {
  models: Visibility
  inherited: Visibility
  revision: number
  writable: boolean
}

function preferences(value: SettingsNamespaceView['value']): Visibility {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('OpenVulcan settings unavailable')
  }
  const { models } = value
  if (!models || typeof models !== 'object' || Array.isArray(models)
    || Object.values(models).some(flag => typeof flag !== 'boolean')) {
    throw new Error('Invalid OpenVulcan model preferences')
  }
  return models as Visibility
}

function snapshot(view: SettingsNamespaceView | undefined, writable: boolean): Snapshot {
  if (!view || view.ns !== section) throw new Error('OpenVulcan settings unavailable')
  return {
    models: preferences(view.value),
    inherited: view.base === undefined ? {} : preferences(view.base),
    revision: view.revision,
    writable,
  }
}

export async function readSettings(remote: Remote) {
  const result = await remote.settings.describe()
  if (!result.ok) throw new Error(result.error.message)
  return snapshot(result.value.namespaces.find(entry => entry.ns === section), result.value.writable)
}

export async function setModel(remote: Remote, current: Snapshot, id: string, value: boolean) {
  if (!current.writable) throw new Error('Read-only profile')
  const path = ['models', id]
  // Returning to the inherited choice must remove the profile override.
  // 恢复继承值时移除配置覆盖，避免卸载后残留无效的补丁条目。
  const change: SettingsPathOpView = value === isEnabled(current.inherited, id)
    ? { op: 'unset', path }
    : { op: 'set', path, value }
  const result = await remote.settings.mutate(section, [change], current.revision)
  if (!result.ok) throw new Error(result.error.message)
  return snapshot(result.value, current.writable)
}
