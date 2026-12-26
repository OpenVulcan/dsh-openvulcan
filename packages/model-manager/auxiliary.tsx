import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import type { Directory } from '../harness/directory.ts'
import { fields, type ModelRemote } from '../harness/providers.ts'
import type { Translate } from './locales.ts'

interface Props {
  t: Translate
  remote: ModelRemote
  directory: Directory
  ns: SettingsNamespaceView
  disabled: boolean
  write(operation: () => Promise<unknown>): Promise<void>
}

export function Auxiliary({ t, remote, directory, ns, disabled, write }: Props) {
  const values = fields(ns.value) ? ns.value : {}
  const saved = fields(values.model) ? values.model : undefined
  const reasoning = typeof values.reasoningEffort === 'string' ? values.reasoningEffort : ''
  const route = saved ?? (directory.auxiliaryAutomatic === 'primary' ? directory.default : directory.auxiliaryAutomatic)
  const effort = directory.groups.find(group => group.id === route?.provider)?.models
    .find(model => model.id === route?.model)?.reasoning?.efforts ?? []
  const options = directory.groups.flatMap(group => group.models.map(model => ({
    key: JSON.stringify([group.id, model.id]), name: group.name + ' · ' + model.name,
    value: { provider: group.id, model: model.id },
  })))
  const key = saved ? JSON.stringify([saved.provider, saved.model]) : ''
  function update(ops: SettingsPathOpView[]) {
    void write(async () => {
      const result = await remote.settings.mutate(ns.ns, ops, ns.revision)
      if (!result.ok) throw new Error(result.error.message)
    })
  }
  const reset: SettingsPathOpView = { op: 'unset', path: ['reasoningEffort'] }
  return <article className="ov-aux">
    <p>{t('auxHint')}</p>
    <div className="ov-actions">
      <select disabled={disabled} aria-label={t('auxiliary')} value={key} onChange={e => {
        const item = options.find(option => option.key === e.target.value)
        if (item || !e.target.value) update([{ op: 'set', path: ['model'], value: item?.value ?? 'automatic' }, reset])
      }}>
        <option value="">{t('autoAux')}</option>
        {key && !options.some(o => o.key === key) && <option disabled value={key}>{t('inactive')} · {key}</option>}
        {options.map(o => <option key={o.key} value={o.key}>{o.name}</option>)}
      </select>
      <select value={reasoning} disabled={disabled || (!reasoning && !effort.length)} aria-label={t('effort')}
        onChange={e => update([e.target.value ? { op: 'set', path: ['reasoningEffort'], value: e.target.value } : reset])}>
        <option value="">{t('automatic')}</option>
        {reasoning && !effort.some(e => e.id === reasoning) && <option disabled value={reasoning}>{reasoning}</option>}
        {effort.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
      </select>
    </div>
  </article>
}
