import { useState } from 'react'
import { validAddition, type Addition } from '../accounts/additions.ts'
import type { ModelApi } from '../model-catalog/runtime.ts'
import type { Translate } from './locales.ts'

export function AdditionalModels({ t, apis, rows, known, disabled, save }: {
  t: Translate
  apis: ModelApi[]
  rows: Addition[]
  known: string[]
  disabled: boolean
  save(rows: Addition[], done: () => void): void
}) {
  const [open, setOpen] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const [removing, setRemoving] = useState<string>()
  function close() {
    setOpen(false)
    setInvalid(false)
    setRemoving(undefined)
  }
  function submit(form: HTMLFormElement) {
    const data = new FormData(form)
    const id = String(data.get('id')).trim()
    const item: Addition = {
      id, name: String(data.get('name')).trim() || id,
      api: apis.length === 1 ? apis[0]! : data.get('api') as ModelApi,
      contextWindow: Number(data.get('contextWindow')), image: data.has('image'),
      ...(data.get('maxTokens') ? { maxTokens: Number(data.get('maxTokens')) } : {}),
    }
    if (!validAddition(item, apis) || known.includes(id) || rows.some(m => m.id === id)) {
      setInvalid(true)
      return
    }
    save([...rows, item], close)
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
        : <button key={model.id} type="button" disabled={disabled || open}
          aria-label={t('deleteModel') + ' · ' + model.id} onClick={() => setRemoving(model.id)}>{model.id} ×</button>)}
    </div>
    {open && <form className="ov-editor" onSubmit={event => { event.preventDefault(); submit(event.currentTarget) }}>
      <div className="ov-pair">
        <label>{t('modelId')}<input name="id" autoFocus required /></label>
        <label>{t('serviceName')}<input name="name" /></label>
        {apis.length > 1 && <label>{t('protocol')}<select name="api" defaultValue="" required>
          <option value="" disabled>—</option>
          {apis.map(api => <option key={api} value={api}>{api}</option>)}
        </select></label>}
      </div>
      <div className="ov-pair">
        <label>{t('capacity')}<input name="contextWindow" type="number" min={1} required /></label>
        <label>{t('maxOutput')}<input name="maxTokens" type="number" min={1} /></label>
      </div>
      <label className="ov-ack"><input name="image" type="checkbox" />{t('imageIn')}</label>
      {invalid && <div role="alert">{t('invalidExtraModel')}</div>}
      <div className="ov-actions">
        <small>{t('sharedModel')}</small>
        <button type="button" disabled={disabled} onClick={close}>{t('cancel')}</button>
        <button className="ov-primary" type="submit" disabled={disabled}>{t('newModel')}</button>
      </div>
    </form>}
  </div>
}
