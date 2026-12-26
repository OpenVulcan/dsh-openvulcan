import { useState } from 'react'
import type { LlmDiscoveredModel } from '@deepseek-ai/dsh-llm/types'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import { commitProfile, customProfile, fields, inLibrary, keyRef, piNamespace, removeProfile,
  type Fields, type ModelRemote, type Profile } from '../harness/providers.ts'
import type { Translate } from './locales.ts'

type Props = {
  row?: Profile
  pi?: SettingsNamespaceView
  protocols: string[]
  levels: string[]
  retries: string[]
  taken: Set<string>
  t: Translate
  remote: ModelRemote
  busy: boolean
  lock(value: boolean): void
  done(id?: string, keyError?: boolean): void
  close(): void
}

function validURL(value: string) {
  const url = URL.parse(value)
  return !!url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash
}

const text = (value: unknown) => typeof value === 'string' ? value : ''
export function ProviderEditor({ row, pi, protocols, levels, retries, taken, t, remote, busy, lock, done, close }: Props) {
  const data = row?.data ?? {}
  const [id, setId] = useState(row?.route.provider ?? '')
  const [name, setName] = useState(text(data.displayName))
  const [url, setUrl] = useState(text(data.baseURL))
  const [protocol, setProtocol] = useState(text(data.api) || (!row ? protocols[0] ?? '' : ''))
  const policy = fields(data.retryPolicy) ? data.retryPolicy : {}
  const [mode, setMode] = useState(text(policy.mode))
  const [secret, setSecret] = useState('')
  const [confirm, setConfirm] = useState<'remove' | 'clear'>()
  const [authorized, setAuthorized] = useState(false)
  const [error, setError] = useState('')
  const [found, setFound] = useState<LlmDiscoveredModel[]>()
  const [models, setModels] = useState<Fields[]>(() => Array.isArray(data.models) ? data.models.filter(fields) : [])
  const [edited, mark] = useState(false)
  const custom = !row || row.route.declared === true
  const editing = row && inLibrary(row)
  const piRoute = !row || row.route.declared !== undefined
  const inputField = piRoute ? 'input' : 'inputModalities'
  const gemini = protocol === 'google-generative-ai'
  const supported = gemini ? levels.filter(l => ['minimal', 'low', 'medium', 'high', 'xhigh'].includes(l)) : levels
  const canEditModels = !(fields(data.modelOverrides) && Object.keys(data.modelOverrides).length)
  const acceptsKey = !row || !!data.apiKeyEnv || !row.route.nativeAuth?.oauth || row.route.nativeAuth.env.length > 0
  const change = editing && url.trim() !== text(data.baseURL)
  const ref = text(data.apiKeyEnv) || keyRef(id)
  const keyRequired = (!editing && !piRoute) || (gemini && !row?.credential?.configured)
  const endpoint = url.trim()
  function updateModels(rows: Fields[]) {
    mark(true)
    setModels(rows)
  }
  function update(index: number, key: string, value: Fields[string]) {
    const next = { ...models[index] }
    if (value === '') delete next[key]
    else next[key] = value
    if (key === 'inputModalities' && Array.isArray(value) && !value.includes('image')) {
      if (!value.length) next[key] = ['text']
      delete next.imagePixelBudget
      delete next.imageTargetBytes
    }
    updateModels(models.map((model, i) => i === index ? next : model))
  }
  async function run(task: () => Promise<void>) {
    if (busy) return
    lock(true)
    setError('')
    try { await task() }
    catch (reason) { setError(reason instanceof Error ? reason.message : t('invalidForm')) }
    finally { lock(false) }
  }
  async function discover() {
    if ((custom || endpoint) && !validURL(endpoint)) throw new Error(t('invalidForm'))
    setFound(undefined)
    const result = await remote.llm.discoverModels(piRoute ? piNamespace : row!.namespace.ns, {
      ...(row && { provider: row.route.provider }), ...(protocol && { api: protocol }),
      ...(endpoint && { baseURL: endpoint }), ...(secret.trim() && { apiKey: secret.trim() }),
    })
    if (!result.ok) throw new Error(t('requestFailed'))
    setFound(result.value)
  }
  async function save() {
    const target = row ?? customProfile(pi!, id.trim(), taken)
    const ids = models.map(m => text(m.id).trim())
    if ((custom && (!protocols.includes(protocol) || !models.length)) || (change && !authorized) ||
      ((custom || endpoint) && !validURL(endpoint)) || (keyRequired && !secret.trim()) ||
      (edited && (new Set(ids).size !== ids.length || ids.some(id => !id)))) throw new Error(t('invalidForm'))
    const patch: Fields = {}
    if (piRoute && name.trim() !== text(data.displayName)) patch.displayName = name.trim()
    if (endpoint !== text(data.baseURL)) patch.baseURL = endpoint
    if (protocol !== text(data.api)) patch.api = protocol
    if (mode !== text(policy.mode)) patch.retryPolicy = mode ? { mode, ...(policy.backoff && { backoff: policy.backoff }) } : ''
    if (gemini && models.some(m => fields(m.reasoningEfforts) &&
      Object.entries(m.reasoningEfforts).some(([key, value]) => !supported.includes(key) || key !== value))) {
      throw new Error(t('invalidForm'))
    }
    if (edited) patch.models = models.map(m => ({ ...m, id: text(m.id).trim() }))
    const stored = await commitProfile(remote, target, patch, secret.trim())
    setSecret('')
    done(target.route.provider, !stored)
  }
  async function remove() {
    if (!row) return
    if (confirm === 'remove') await removeProfile(remote, row)
    else if (confirm === 'clear') {
      const result = await remote.credentials.unset(ref)
      if (!result.ok) throw new Error(result.error.message)
    } else return
    done()
  }
  if (confirm) return <div>
    <p>{t(confirm === 'remove' ? 'removeHint' : 'removeKeyHint')}</p>
    {error && <p role="alert">{error}</p>}
    <div className="ov-actions">
      <button type="button" disabled={busy} onClick={() => setConfirm(undefined)}>{t('cancel')}</button>
      <button type="button" className="ov-delete" disabled={busy}
        onClick={() => void run(remove)}>{t(confirm === 'remove' ? 'removeProvider' : 'removeKey')}</button>
    </div>
  </div>
  return <form onSubmit={e => { e.preventDefault(); void run(save) }}>
    <fieldset disabled={busy} className="ov-editor">
      {row?.route.error && <p role="alert">{row.route.error}</p>}
      {piRoute && <div className="ov-pair">
        <label>{t('serviceId')}<input required disabled={!!row} pattern="[a-z][a-z0-9]*(?:-[a-z0-9]+)*"
          value={id} onChange={e => setId(e.target.value)} /></label>
        <label>{t('serviceName')}<input value={name} placeholder={row?.route.displayName}
          onChange={e => setName(e.target.value)} /></label>
      </div>}
      <div className="ov-pair">
        {piRoute && <label>{t('protocol')}<select value={protocol} required={custom}
          onChange={e => { setProtocol(e.target.value); setFound(undefined) }}>
          {!custom && <option value="">{t('automatic')}</option>}
          {protocols.map(p => <option key={p} value={p}>{p}</option>)}
        </select></label>}
        <label>{t('endpoint')}<input type="url" required={custom} value={url} placeholder={row?.route.defaultBaseURL ?? 'https://…'}
          onChange={e => { setUrl(e.target.value); setAuthorized(false); setFound(undefined) }} /></label>
      </div>
      {change && <label className="ov-ack"><input type="checkbox" required checked={authorized}
        onChange={e => setAuthorized(e.target.checked)} />{t('changeEndpoint')}</label>}
      {acceptsKey && <label>{t('accountKey')}<input type="password" required={keyRequired} autoComplete="off"
        placeholder={editing ? t('keepCredential') : id ? ref : ''} value={secret}
        onChange={e => { setSecret(e.target.value); setFound(undefined) }} /></label>}
      {row?.credential?.configured && <div className="ov-heading">
        <span>{t('credentialSaved')}</span>
        {row.credential.writable && text(data.apiKeyEnv) && <button type="button"
          onClick={() => setConfirm('clear')}>{t('removeKey')}</button>}
      </div>}
      {row?.route.nativeAuth?.oauth && <p>{t('useAccount')}</p>}
      {retries.length > 0 && <label>{t('retryPolicy')}<select value={mode} onChange={e => setMode(e.target.value)}>
        <option value="">{t('automatic')}</option>
        {retries.map(value => <option key={value} value={value}>{value === 'normal' ? t('retryNormal')
          : value === 'always' ? t('retryAlways') : value}</option>)}
      </select></label>}
      {!canEditModels && <p>{t('overrideHint')}</p>}
      {canEditModels && <>
        <div className="ov-heading"><strong>{t('nav')}</strong>
          <button type="button" onClick={() => void run(discover)}>{t('fetchModels')}</button>
          <button type="button" onClick={() => updateModels([...models, { id: '' }])}>{t('newModel')}</button>
        </div>
        {!custom && <p>{t('modelHint')}</p>}
        {found && (found.length ? <select aria-label={t('pickModel')} value="" onChange={event => {
          const model = found.find(m => m.id === event.target.value)
          if (!model) return
          const { id, name, contextWindow, maxTokens, inputModalities } = model
          updateModels([...models, { id, ...(name && { name }), ...(contextWindow && { contextWindow }),
            ...(maxTokens && { maxTokens }), ...(inputModalities?.length && { [inputField]: [...inputModalities] }) }])
        }}>
          <option value="">{t('pickModel')}</option>
          {found.map(m => <option key={m.id} disabled={models.some(row => row.id === m.id)} value={m.id}>{m.name ?? m.id}</option>)}
        </select> : <p>{t('noResults')}</p>)}
        {models.map((model, index) => <div className="ov-model-edit" key={index}>
          <div className="ov-pair">
            <label>{t('modelId')} {index + 1}<input required value={text(model.id)}
              onChange={e => update(index, 'id', e.target.value)} /></label>
            <label>{t('serviceName')} {index + 1}<input value={text(model.name)}
              onChange={e => update(index, 'name', e.target.value)} /></label>
          </div>
          <div className="ov-pair">
            {(['contextWindow', 'maxTokens'] as const).map(field => <label key={field}>
              {t(field === 'contextWindow' ? 'capacity' : 'maxOutput')} {index + 1}
              <input type="number" min="1" step="1" value={typeof model[field] === 'number' ? model[field] : ''}
                onChange={e => update(index, field, e.target.value ? Number(e.target.value) : '')} />
            </label>)}
          </div>
          <details>
            <summary>{t('advanced')}</summary>
            <div className="ov-actions">{t('inputs')}
              {(['text', 'image'] as const).map(kind => {
                const raw = model[inputField]
                const inputs = Array.isArray(raw) ? raw : piRoute ? [] : ['text']
                return <label key={kind} className="ov-ack">
                  <input type="checkbox" disabled={!piRoute && inputs.length === 1 && inputs.includes(kind)} checked={inputs.includes(kind)}
                    onChange={e => update(index, inputField, e.target.checked ? [...inputs, kind] : inputs.filter(k => k !== kind))} />
                  {t(kind)}
                </label>
              })}
            </div>
            {supported.length > 0 && <div className="ov-actions">{t('effort')}
              <select aria-label={t('effort')} value={model.reasoningEfforts === false ? 'off' : fields(model.reasoningEfforts) ? 'levels' : ''}
                onChange={e => update(index, 'reasoningEfforts', e.target.value === 'off' ? false
                  : e.target.value ? Object.fromEntries(supported.filter(l => l !== 'off').map(l => [l, l])) : '')}>
                <option value="">{t('automatic')}</option>
                <option value="off">{t('disabled')}</option>
                <option value="levels">{t('customEffort')}</option>
              </select>
              {fields(model.reasoningEfforts) && supported.map(l => {
                const mapped = model.reasoningEfforts as Fields
                return <label key={l} className="ov-ack">
                  <input type="checkbox" checked={Object.hasOwn(mapped, l)} onChange={e => {
                    const next = { ...mapped }
                    if (e.target.checked) next[l] = l === 'off' ? null : l
                    else delete next[l]
                    update(index, 'reasoningEfforts', Object.keys(next).length ? next : false)
                  }} />{l}
                </label>
              })}
            </div>}
          </details>
          <button className="ov-delete" type="button"
            onClick={() => updateModels(models.filter((_, i) => i !== index))}>{t('deleteModel')}</button>
        </div>)}
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="ov-actions">
        {row?.removable && <button type="button" className="ov-delete" onClick={() => setConfirm('remove')}>{t('removeProvider')}</button>}
        <button type="button" onClick={close}>{t('cancel')}</button>
        <button type="submit" className="ov-primary">{t(editing ? 'accountSave' : 'addService')}</button>
      </div>
    </fieldset>
  </form>
}
