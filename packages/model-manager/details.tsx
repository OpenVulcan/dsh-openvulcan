import { DefaultPicker, type DefaultNode } from './threshold-settings.tsx'
import { useEffect, useState } from 'react'
import { detailsPath, type Directory, type LibraryRow, type ModelDetails } from '../harness/directory.ts'
import { automaticWindow, windowCeiling, windowOptions, type PlanWindow } from '../provider-chatgpt/windows.ts'
import { modelEdits, readDraft, supportedLevels, type ModelTarget, type Draft } from '../harness/model-options.ts'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { InputTypes, ReasoningOptions } from './capabilities.tsx'
import { levelName } from './levels.ts'
import type { Translate } from './locales.ts'
import type { SpeedPreference, SpeedOptions } from '../provider-chatgpt/contracts.ts'
import type { DirectInput } from '../accounts/contracts.ts'
import { inputLimit } from '../media/input.ts'

export async function fetchDetails(provider: string, model: string, signal: AbortSignal): Promise<ModelDetails> {
  const response = await fetch(detailsPath, {
    method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider, model }), signal, cache: 'no-store', redirect: 'error',
  })
  if (!response.ok) throw new Error('Model details unavailable.')
  return response.json()
}

interface SpeedSetting {
  preference?: SpeedPreference
  writable: boolean
  change(value?: SpeedPreference): void
}

function SpeedPicker({ provider, model, setting, t, busy }: {
  provider: string; model: string; setting: SpeedSetting; t: Translate; busy: boolean
}) {
  const [options, setOptions] = useState<SpeedOptions | null>()
  const [failed, fail] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    fail(false)
    setOptions(undefined)
    void fetch(detailsPath, {
      method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'speeds', provider, model }), signal: controller.signal, cache: 'no-store', redirect: 'error',
    }).then(async response => {
      if (!response.ok) throw new Error('Speed lookup failed.')
      const result: SpeedOptions | null = await response.json()
      if (!controller.signal.aborted) setOptions(result)
    }).catch(() => { if (!controller.signal.aborted) fail(true) })
    return () => controller.abort()
  }, [provider, model, attempt])
  const { preference, writable, change } = setting
  if (failed) return <div className="ov-window"><p role="alert">{t('speedError')}</p>
    <button type="button" onClick={() => retry(n => n + 1)}>{t('speedCheck')}</button>
    {preference && <button type="button" disabled={busy || !writable} onClick={() => change()}>{t('speedStandard')}</button>}
  </div>
  if (!options) return null
  const selected = preference?.owner === options.owner ? preference.tier : undefined
  if (!options.tiers.length && !selected) return null
  return <div className="ov-window">
    <label>{t('responseSpeed')}
      <select aria-label={t('responseSpeed')} disabled={!writable || busy} value={selected ?? ''}
        onChange={event => {
          const tier = options.tiers.find(value => value === event.target.value)
          change(tier && { owner: options.owner, tier })
        }}>
        <option value="">{t('speedStandard')}</option>
        {selected && !options.tiers.includes(selected) && <option value={selected} disabled>{t('inactive')}</option>}
        {options.tiers.map(tier => <option key={tier} value={tier}>{t(tier === 'ultrafast' ? 'speedUltra' : 'speedFast')}</option>)}
      </select>
    </label>
    <p>{t('speedHint')}</p>
  </div>
}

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

interface Parameters {
  target: ModelTarget
  levels: string[]
  apply(ops: SettingsPathOpView[]): void
}

function ModelParameters({ options, details, t, busy, row }: {
  options: Parameters; details: ModelDetails; t: Translate; busy: boolean; row: LibraryRow
}) {
  const { target, apply } = options
  const [draft, setDraft] = useState(() => readDraft(target))
  const levels = supportedLevels(target.api, options.levels)
  const { ops, error } = modelEdits(target, draft, details, levels)
  const patch = (value: Partial<Draft>) => setDraft(last => ({ ...last, ...value }))
  const reset: Draft = { contextWindow: '', maxTokens: '', input: [] }
  return <form className="ov-parameters" aria-label={t('parameters')} onSubmit={e => {
    e.preventDefault()
    if (!busy && ops?.length) apply(ops)
  }}>
    <fieldset className="ov-editor" disabled={busy}>
      <div className="ov-param-grid">
        {(['contextWindow', 'maxTokens'] as const).map(key => {
          const effective = key === 'contextWindow' ? details.contextWindow : details.defaultMaxTokens
          return <label key={key}>{t(key === 'contextWindow' ? 'capacity' : 'maxOutput')}
            <input type="number" name={key} min={1} step={1} max={target.limits?.[key] ?? Number.MAX_SAFE_INTEGER}
              value={draft[key]} onChange={e => patch({ [key]: e.target.value })}
              placeholder={target.current[key] === undefined && effective ? String(effective) : t('automatic')} />
          </label>
        })}
        {target.custom && <InputTypes t={t} inherit inputs={draft.input ?? []}
          change={input => patch({ input: input.filter(v => typeof v === 'string') })} />}
        {target.pi && <ReasoningOptions t={t} levels={levels} api={target.api} mode={draft.forceAdaptiveThinking}
          changeMode={forceAdaptiveThinking => patch({ forceAdaptiveThinking })}
          value={draft.reasoningEfforts} defaults={row.reasoning?.efforts.map(e => e.id)}
          change={reasoningEfforts => patch({ reasoningEfforts })} />}
      </div>
      {error && <p role="alert">{t(error)}</p>}
      <div className="ov-actions">
        <p>{t('sharedModel')} {target.explicitCatalog && t('explicitHint')}</p>
        <button type="button" onClick={() => setDraft(reset)} disabled={!draft.contextWindow && !draft.maxTokens &&
          !draft.input?.length && draft.reasoningEfforts === undefined && draft.forceAdaptiveThinking === undefined}>{t('resetModel')}</button>
        <button type="submit" className="ov-primary" disabled={!ops?.length}>{t('saveModel')}</button>
      </div>
    </fieldset>
  </form>
}

interface Props {
  options?: Parameters
  node?: DefaultNode
  windowSetting?: WindowSetting
  speed?: SpeedSetting
  inputs?: { kind: DirectInput; enabled: boolean; writable: boolean; change(value: boolean): void }[]
  t: Translate
  catalog: Directory
  row: LibraryRow
  provider: string
  effort?: string
  stored?: string
  editable: boolean
  busy: boolean
  onSave(effort?: string): void
}

const inputLabels = { audio: 'audioInput', file: 'pdfInput', video: 'videoInput' } as const

export function Details({ t, catalog, row, provider, effort, stored, editable, busy, onSave, windowSetting, speed, inputs, options, node }: Props) {
  const [details, setDetails] = useState<ModelDetails>()
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const [level, setLevel] = useState(effort ?? '')
  const choices = row.reasoning?.efforts ?? []
  useEffect(() => {
    const abort = new AbortController()
    setFailed(false)
    async function load() {
      try {
        const value = await fetchDetails(provider, row.id, abort.signal)
        if (!abort.signal.aborted) setDetails(value)
      } catch {
        if (!abort.signal.aborted) setFailed(true)
      }
    }
    void load()
    return () => abort.abort()
  }, [provider, row.id, catalog, retry])

  return <div className="ov-details">
    {failed ? <p role="alert">{t('detailsFailed')}{' '}
      <button type="button" onClick={() => setRetry(value => value + 1)}>{t('retry')}</button>
    </p> : !details ? <p>{t('loading')}</p> : <>
      <div className="ov-facts">
        <dl>
          {details.contextWindow != null && <div><dt>{t('capacity')}</dt><dd>{details.contextWindow.toLocaleString()}</dd></div>}
          {windowSetting?.bounds.maximum != null && <div>
            <dt>{t('planLimit')}</dt><dd>{windowSetting.bounds.maximum.toLocaleString()}</dd>
          </div>}
          {details.defaultMaxTokens != null && <div><dt>{t('output')}</dt><dd>{details.defaultMaxTokens.toLocaleString()}</dd></div>}
          {!!details.input?.length && <div><dt>{t('inputs')}</dt><dd>{details.input.map(input =>
            input === 'audio' || input === 'video' || input === 'file' ? t(inputLabels[input]) :
              input === 'image' || input === 'text' ? t(input) : input).join(' · ')}</dd></div>}
        </dl>
        <code>{row.key}</code>
      </div>
      {options && <ModelParameters key={options.target.ns + ':' + options.target.revision}
        options={options} details={details} t={t} busy={busy} row={row} />}
      {node && !!details.contextWindow && <DefaultPicker setting={node} limit={details.contextWindow} t={t} />}
      <div className="ov-preferences">
        {!!inputs?.length && <div className="ov-window">
          <div className="ov-actions">{inputs.map(input => <label key={input.kind}>
            <input type="checkbox" className="vk-check" data-direct-input={input.kind} checked={input.enabled}
              disabled={!input.writable || busy} onChange={e => input.change(e.target.checked)} />
            {t(inputLabels[input.kind])}{input.kind === 'audio' && ' (WAV / MP3)'}
          </label>)}</div>
          <p>{t('directInputHint')} · {inputLimit / 1024 ** 2} MiB</p>
        </div>}
        {speed && <SpeedPicker provider={provider} model={row.id} setting={speed} t={t} busy={busy} />}
        {windowSetting && <WindowPicker setting={windowSetting} t={t} busy={busy} />}
        {(!!choices.length || editable) && <div>
          <div className="ov-actions">
            {!!choices.length && <label>{t('effort')}
              <select aria-label={t('effort')} disabled={!editable || busy} value={level} onChange={event => setLevel(event.target.value)}>
                <option value="">{t('automatic')}</option>
                {choices.map(choice => <option value={choice.id} key={choice.id}>{levelName(choice.id, t, choice.name)}</option>)}
              </select>
            </label>}
            {editable && <button type="button" className="ov-primary"
              disabled={busy || (row.isDefault && level === (stored ?? '') && level === (catalog.default.reasoningEffort ?? '')) ||
                (!!level && !choices.some(option => option.id === level))}
              onClick={() => onSave(level || undefined)}>{t('setDefault')}</button>}
          </div>
          {editable && <p>{t('forNew')}</p>}
        </div>}
      </div>
    </>}
  </div>
}
