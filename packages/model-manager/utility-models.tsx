import { useEffect, useState } from 'react'
import type { UtilityChoice, UtilityTarget } from '../media/utilities.ts'
import type { UtilityKind } from '../model-catalog/runtime.ts'
import { catalogPath } from '../model-catalog/routes.ts'
import type { Translate } from './locales.ts'

type Props = {
  t: Translate; disabled: boolean; revision: number
  selected?: Record<string, UtilityTarget>
  save(kind: UtilityKind, choice?: UtilityTarget): void
}

const identity = (item: UtilityTarget) => JSON.stringify([item.provider, item.account, item.model])

export function UtilityModels({ t, disabled, selected, revision, save }: Props) {
  const [choices, setChoices] = useState<UtilityChoice[]>()
  const [failed, setFailed] = useState(false)
  const [reload, refresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setFailed(false)
    fetch(catalogPath, { method: 'POST', cache: 'no-store', redirect: 'error', signal,
      headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'utility-models' }) })
      .then(response => { if (!response.ok) throw new Error(); return response.json() })
      .then(rows => { if (!signal.aborted) setChoices(rows) })
      .catch(() => { if (!signal.aborted) setFailed(true) })
    return () => controller.abort()
  }, [revision, reload])
  if (failed) return <p role="alert">{t('accountFail')} <button type="button"
    onClick={() => refresh(n => n + 1)}>{t('retry')}</button></p>
  if (!choices || (!choices.length && !Object.keys(selected ?? {}).length)) return null
  return <article className="ov-aux ov-utilities">
    <h3 className="vk-ms-section-title">{t('utilityModels')}</h3>
    <p>{t('utilityHint')}</p>
    {(['embedding', 'rerank', 'decision'] as const).map(kind => {
      const rows = choices.filter(item => item.kind === kind)
      const saved = selected?.[kind]
      const value = saved ? identity(saved) : ''
      if (!rows.length && !saved) return null
      return <label key={kind} className="ov-aux-controls">
        <span>{t(kind)}</span>
        <select disabled={disabled} data-utility={kind} value={value} onChange={e => {
          const row = rows.find(item => identity(item) === e.target.value)
          save(kind, row && { provider: row.provider, account: row.account, model: row.model })
        }}>
          <option value="">{t('noPreference')}</option>
          {saved && !rows.some(item => identity(item) === value) &&
            <option disabled value={value}>{t('inactive')} · {saved.model}</option>}
          {rows.map(item => <option key={identity(item)} value={identity(item)}>
            {item.service} · {item.label} · {item.name}
          </option>)}
        </select>
      </label>
    })}
  </article>
}
