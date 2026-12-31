import { serviceLevels } from '../accounts/contracts.ts'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { modelEdits, readDraft, supportedLevels, validMapping, type ModelTarget } from '../harness/model-options.ts'
import type { Fields } from '../harness/providers.ts'
import { Mapping } from './capabilities.tsx'
import { useState } from 'react'
import { validAddition, type Addition } from '../accounts/additions.ts'
import type { ModelApi } from '../model-catalog/runtime.ts'
import type { Translate } from './locales.ts'

export function AdditionalModels({ t, apis, rows, known, disabled, save, target, commit }: {
  t: Translate
  apis: ModelApi[]
  rows: Addition[]
  known: string[]
  disabled: boolean
  target(id: string): ModelTarget | undefined
  commit(target: ModelTarget, ops: SettingsPathOpView[], done: () => void): void
  save(rows: Addition[], done: () => void, effort?: { id: string; value: Fields | false }): void
}) {
  const [open, setOpen] = useState(false)
  const [api, setApi] = useState<ModelApi | ''>(apis.length === 1 ? apis[0]! : '')
  const [efforts, setEfforts] = useState<Fields | false>()
  const [edit, setEdit] = useState<{ id: string; model: ModelTarget }>()
  const protocol = edit?.model.api ?? api
  const levels = supportedLevels(protocol, [...serviceLevels])
  const updated = edit && modelEdits(edit.model, { ...readDraft(edit.model), reasoningEfforts: efforts }, {}, levels)
  const [invalid, setInvalid] = useState<'invalidMapping' | 'invalidExtraModel'>()
  const error = invalid ?? updated?.error
  const [removing, setRemoving] = useState<string>()
  function close() {
    setOpen(false)
    setEdit(undefined)
    setApi(apis.length === 1 ? apis[0]! : '')
    setEfforts(undefined)
    setInvalid(undefined)
    setRemoving(undefined)
  }
  function submit(form: HTMLFormElement) {
    if (disabled) return
    if (edit) {
      if (updated?.ops?.length) commit(edit.model, updated.ops, close)
      return
    }
    const data = new FormData(form)
    const id = String(data.get('id')).trim()
    if (!api || !validMapping(efforts, levels, api === 'google-generative-ai')) { setInvalid('invalidMapping'); return }
    const item: Addition = {
      id, name: String(data.get('name')).trim() || id,
      api,
      contextWindow: Number(data.get('contextWindow')), image: data.has('image'),
      ...(data.get('maxTokens') ? { maxTokens: Number(data.get('maxTokens')) } : {}),
    }
    if (!validAddition(item, apis) || known.includes(id) || rows.some(m => m.id === id)) {
      setInvalid('invalidExtraModel')
      return
    }
    save([...rows, item], close, efforts === undefined ? undefined : { id, value: efforts })
  }
  return <div className="ov-additional-models">
    <div className="ov-actions">
      {!open && <button type="button" disabled={disabled} onClick={() => { close(); setOpen(true) }}>＋ {t('newModel')}</button>}
      {rows.map(model => removing === model.id
        ? <span key={model.id} className="ov-actions">
          <button type="button" disabled={disabled} onClick={() => save(rows.filter(m => m.id !== model.id), close)}>
            {t('deleteModel')} · {model.id}</button>
          <button type="button" disabled={disabled} onClick={close}>{t('cancel')}</button>
        </span>
        : <span key={model.id} className="ov-addition">
          <button type="button" disabled={disabled || open || !target(model.id)?.pi}
            title={t('mapping')} onClick={() => {
              const item = target(model.id)
              if (!item) return
              close()
              setEdit({ id: model.id, model: item })
              setEfforts(readDraft(item).reasoningEfforts)
              setOpen(true)
            }}>{model.id}</button>
          <button type="button" disabled={disabled || open}
            aria-label={t('deleteModel') + ' · ' + model.id} onClick={() => setRemoving(model.id)}>×</button>
        </span>)}
    </div>
    {open && <form className="ov-editor" onSubmit={event => { event.preventDefault(); submit(event.currentTarget) }}>
      {edit ? <strong>{edit.id} · {protocol}</strong> : <>
        <div className="ov-pair">
          <label>{t('modelId')}<input name="id" autoFocus required /></label>
          <label>{t('serviceName')}<input name="name" /></label>
          {apis.length > 1 && <label>{t('protocol')}<select name="api" value={api} required
            onChange={e => { setApi(e.target.value as ModelApi); setEfforts(undefined) }}>
            <option value="" disabled>—</option>
            {apis.map(api => <option key={api} value={api}>{api}</option>)}
          </select></label>}
        </div>
        <div className="ov-pair">
          <label>{t('capacity')}<input name="contextWindow" type="number" min={1} required /></label>
          <label>{t('maxOutput')}<input name="maxTokens" type="number" min={1} /></label>
        </div>
        <label className="ov-ack"><input name="image" type="checkbox" />{t('imageIn')}</label>
      </>}
      {protocol && <Mapping t={t} levels={levels} identity={protocol === 'google-generative-ai'} value={efforts}
        change={value => { setEfforts(value); setInvalid(undefined) }} />}
      {error && <div role="alert">{t(error)}</div>}
      <div className="ov-actions">
        <small>{t('sharedModel')}</small>
        <button type="button" disabled={disabled} onClick={close}>{t('cancel')}</button>
        <button className="ov-primary" type="submit" disabled={disabled || (!!edit && !updated?.ops?.length)}>
          {t(edit ? 'saveModel' : 'newModel')}</button>
      </div>
    </form>}
  </div>
}
