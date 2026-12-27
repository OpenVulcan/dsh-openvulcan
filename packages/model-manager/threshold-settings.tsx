import { useState } from 'react'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { section } from '../core/catalog.ts'
import { defaultThreshold, formatNode, initialNodes, nodesFor, parseNode, type Thresholds } from '../core/thresholds.ts'
import type { Remote } from '../harness/settings.ts'
import type { Translate } from './locales.ts'

export async function writeThreshold(remote: Remote, ns: SettingsNamespaceView, op: SettingsPathOpView) {
  const result = await remote.settings.mutate(section, [op], ns.revision)
  if (!result.ok) throw new Error(result.error.message)
  return result.value.value as Thresholds
}

export function ThresholdSettings({ config, disabled, save, t }: {
  config: Thresholds; disabled: boolean; save(nodes?: number[]): void; t: Translate
}) {
  const [input, setInput] = useState('')
  const nodes = [...new Set(config.thresholdNodes ?? initialNodes)].sort((a, b) => a - b)
  const value = parseNode(input)
  const valid = !!value && !nodes.includes(value)
  return <article className="ov-aux ov-threshold-settings">
    <h3>{t('thresholds')}</h3>
    <p>{t('thresholdHint')}</p>
    <div className="ov-nodes">
      {nodes.map(n => <button type="button" disabled={disabled} data-remove-node={n} key={n}
        aria-label={t('removeNode') + ' ' + n} onClick={() => save(nodes.filter(x => x !== n))}>
        {formatNode(n, '')} <span aria-hidden="true">×</span></button>)}
    </div>
    <form className="ov-actions" onSubmit={e => {
      e.preventDefault()
      if (valid && !disabled) { save([...nodes, value].sort((a, b) => a - b)); setInput('') }
    }}>
      <input aria-label={t('thresholds')} value={input} placeholder="300000 / 300K" disabled={disabled}
        aria-invalid={!!input && !valid} onChange={e => setInput(e.target.value)} />
      <button type="submit" className="ov-primary" disabled={!valid || disabled}>{t('addNode')}</button>
      <button type="button" disabled={disabled} onClick={() => save()}>{t('restoreEffort')}</button>
    </form>
    <small>{t('nodesHint')}</small>
  </article>
}

export interface DefaultNode {
  config: Thresholds; route: string; disabled: boolean; save(value: number): void
}
export function DefaultPicker({ setting, limit, t }: { setting: DefaultNode; limit: number; t: Translate }) {
  const { config, route, disabled, save } = setting
  const current = defaultThreshold(config, route, limit)
  return <div className="ov-node-default ov-actions">
    <label>{t('defaultNode')} <select aria-label={t('defaultNode')} data-ov-default-node=""
      disabled={disabled} value={current} onChange={event => save(Number(event.target.value))}>
      <option value={0}>{t('autoAux')}</option>
      {nodesFor(config, limit, current).map(n => <option key={n} value={n}>{formatNode(n, '')}</option>)}
    </select></label>
    <small>{t('thresholdShort')}</small>
  </div>
}
