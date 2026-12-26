import { useEffect, useState } from 'react'
import { detailsPath, type Directory, type LibraryRow, type ModelDetails } from '../harness/directory.ts'
import { automaticWindow, windowCeiling, windowOptions, type PlanWindow } from '../provider-chatgpt/windows.ts'
import type { Translate } from './locales.ts'

interface WindowSetting {
  bounds: PlanWindow
  preference?: number
  writable: boolean
  change(value: number): void
}

function WindowPicker({ setting, t, busy }: { setting: WindowSetting; t: Translate; busy: boolean }) {
  const { bounds, preference = automaticWindow, writable, change } = setting
  const ceiling = windowCeiling(bounds)
  return <div className="ov-window">
    <label>{t('windowChoice')}
      <select aria-label={t('windowChoice')} disabled={!writable || busy} value={preference}
        onChange={event => change(Number(event.target.value))}>
        <option value={automaticWindow}>{t('recommended')} · {bounds.recommended.toLocaleString()}</option>
        {windowOptions(bounds, preference).map(tokens =>
          <option key={tokens} value={tokens} disabled={tokens > ceiling}>{tokens.toLocaleString()}</option>)}
      </select>
    </label>
    {preference > ceiling && <p role="alert">{t('limited')}</p>}
    <p>{t('windowHint')}</p>
  </div>
}

interface Props {
  windowSetting?: WindowSetting
  t: Translate
  catalog: Directory
  row: LibraryRow
  provider: string
  effort?: string
  editable: boolean
  busy: boolean
  onSave(effort?: string): void
}

export function Details({ t, catalog, row, provider, effort, editable, busy, onSave, windowSetting }: Props) {
  const [details, setDetails] = useState<ModelDetails>()
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [level, setLevel] = useState(effort ?? '')
  const choices = row.reasoning?.efforts ?? []
  useEffect(() => {
    const abort = new AbortController()
    setFailed(false)
    setDetails(undefined)
    async function load() {
      try {
        const response = await fetch(detailsPath, {
          method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider, model: row.id }),
          signal: abort.signal, cache: 'no-store', redirect: 'error',
        })
        if (!response.ok) throw new Error()
        const value: ModelDetails = await response.json()
        if (!abort.signal.aborted) setDetails(value)
      } catch {
        if (!abort.signal.aborted) setFailed(true)
      }
    }
    void load()
    return () => abort.abort()
  }, [provider, row.id, catalog, retry])

  return <div className="ov-details">
    <code>{row.key}</code>
    {failed ? <p role="alert">{t('detailsFailed')}{' '}
      <button type="button" onClick={() => setRetry(value => value + 1)}>{t('retry')}</button>
    </p> : !details ? <p>{t('loading')}</p> :
      <dl>
        {details.contextWindow != null && <div><dt>{t('capacity')}</dt><dd>{details.contextWindow.toLocaleString()}</dd></div>}
        {windowSetting?.bounds.maximum != null && <div>
          <dt>{t('planLimit')}</dt><dd>{windowSetting.bounds.maximum.toLocaleString()}</dd>
        </div>}
        {details.defaultMaxTokens != null && <div><dt>{t('output')}</dt><dd>{details.defaultMaxTokens.toLocaleString()}</dd></div>}
        {!!details.input?.length && <div><dt>{t('inputs')}</dt><dd>{details.input.map(input =>
          input === 'image' || input === 'text' ? t(input) : input).join(' · ')}</dd></div>}
      </dl>}
    {windowSetting && <WindowPicker setting={windowSetting} t={t} busy={busy} />}
    <div className="ov-actions">
      {!!choices.length && <label>{t('effort')}{' '}
        <select aria-label={t('effort')} disabled={!editable || busy} value={level} onChange={event => setLevel(event.target.value)}>
          <option value="">{t('automatic')}</option>
          {choices.map(choice => <option value={choice.id} key={choice.id}>{choice.name}</option>)}
        </select>
      </label>}
      {editable && <button type="button" className="ov-primary"
        disabled={busy || !details || (row.isDefault && level === (effort ?? '')) ||
          (!!level && !choices.some(option => option.id === level))}
        onClick={() => onSave(level || undefined)}>{t('setDefault')}</button>}
    </div>
    {editable && <p>{t('forNew')}</p>}
  </div>
}
