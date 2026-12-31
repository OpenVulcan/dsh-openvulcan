import { useState } from 'react'
import type { LlmDiscoveredModel } from '@deepseek-ai/dsh-llm/types'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import { commitProfile, customProfile, fields, inLibrary, keyRef, piNamespace, removeProfile,
  type Fields, type ModelRemote, type Profile } from '../harness/providers.ts'
import { adaptiveOverride, modelProtocol, supportedLevels, thinkingCompat, validMapping } from '../harness/model-options.ts'
import { canOmitName, type AccountDirectory, type AccountSource } from '../accounts/contracts.ts'
import { accounts } from './accounts.tsx'
import { InputTypes, ReasoningOptions } from './capabilities.tsx'
import type { Translate } from './locales.ts'

type Props = {
  row?: Profile
  source?: AccountSource
  info?: AccountDirectory
  managedModels?: boolean
  pi?: SettingsNamespaceView
  protocols: string[]
  levels: string[]
  retries: string[]
  taken: Set<string>
  t: Translate
  remote: ModelRemote
  busy: boolean
  lock(value: boolean): void
  done(id?: string, keyError?: boolean, account?: string, nameError?: boolean): void
  close(): void
}

function validURL(value: string) {
  const url = URL.parse(value)
  return !!url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.hash
}

const text = (value: unknown) => typeof value === 'string' ? value : ''
export function ProviderEditor({ row, source, info, managedModels, pi, protocols, levels, retries, taken, t, remote, busy, lock, done, close }: Props) {
  const data = row?.data ?? {}
  const [id, setId] = useState(row?.route.provider ?? '')
  const [name, setName] = useState(text(data.displayName))
  const [original] = useState(source)
  const [label, setLabel] = useState(original?.originalLabel ?? '')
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
  const supported = supportedLevels(protocol, levels)
  const entryModels = managedModels && !custom && !(Array.isArray(data.models) && data.models.length)
    && url.trim() === text(data.baseURL) && protocol === text(data.api)
  const canEditModels = !entryModels && !(fields(data.modelOverrides) && Object.keys(data.modelOverrides).length)
  const acceptsKey = !row || !!data.apiKeyEnv || !row.route.nativeAuth?.oauth || row.route.nativeAuth.env.length > 0
  const change = editing && url.trim() !== text(data.baseURL)
  const ref = text(data.apiKeyEnv) || keyRef(id)
  const keyRequired = (!editing && !piRoute) || (gemini && !row?.credential?.configured)
  const endpoint = url.trim()
  const namedAccount = custom && acceptsKey
  const optional = !original || canOmitName(original, info?.accounts ?? [], original.id)
  const apiOf = (model: Fields) => modelProtocol(protocol, text(model.id).trim(), source?.anthropicModels)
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
    const provider = target.route.provider
    const accountName = label.trim()
    if (namedAccount && ((!optional && !accountName) || info?.accounts.some(a =>
      a.provider === provider && a.label.toLowerCase() === accountName.toLowerCase()))) throw new Error(t('nameFailed'))
    const ids = models.map(m => text(m.id).trim())
    if ((custom && (!protocols.includes(protocol) || !models.length)) || (change && !authorized) ||
      ((custom || endpoint) && !validURL(endpoint)) || (keyRequired && !secret.trim()) ||
      (canEditModels && edited && (new Set(ids).size !== ids.length || ids.some(id => !id)))) throw new Error(t('invalidForm'))
    const patch: Fields = {}
    if (piRoute && name.trim() !== text(data.displayName)) patch.displayName = name.trim()
    if (endpoint !== text(data.baseURL)) patch.baseURL = endpoint
    if (protocol !== text(data.api)) patch.api = protocol
    if (mode !== text(policy.mode)) patch.retryPolicy = mode ? { mode, ...(policy.backoff && { backoff: policy.backoff }) } : ''
    if (piRoute && (canEditModels && edited || patch.api !== undefined) &&
      models.some(m => !validMapping(m.reasoningEfforts, supported, gemini))) throw new Error(t('invalidMapping'))
    if (canEditModels && (edited || (patch.api !== undefined && models.some(m => adaptiveOverride(m) !== undefined)))) {
      patch.models = models.map(m => {
        const next: Fields = { ...m, id: text(m.id).trim() }
        if (apiOf(m) !== 'anthropic-messages' && adaptiveOverride(m) !== undefined) {
          const compat = thinkingCompat(m, undefined)
          if (compat) next.compat = compat
          else delete next.compat
        }
        return next
      })
    }
    const stored = await commitProfile(remote, target, patch, secret.trim())
    setSecret('')
    // The profile must exist before its name can be bound. Never replay a credential write on a name conflict.
    // 先创建入口再绑定账号名，名称冲突时不要重复写入密钥。
    if (namedAccount && (accountName !== (original?.originalLabel ?? '') || (accountName && (change || patch.api !== undefined)))) {
      try {
        const current = (await accounts()).sources.find(s => s.id === provider && s.custom)
        if (!current || (!change && patch.api === undefined && original && current.binding !== original.binding)) {
          throw new Error('Account binding changed.')
        }
        const previous = current.binding === original?.binding ? original.originalLabel : undefined
        if (current.originalLabel !== previous) throw new Error('Account name changed.')
        if ((previous ?? '') !== accountName) await accounts({ action: 'name-original', provider, binding: current.binding,
          previous: previous ?? null, label: accountName || null })
      } catch { done(provider, !stored, undefined, true); return }
    }
    done(provider, !stored)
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
  return <form className="ov-provider-form" onSubmit={e => { e.preventDefault(); void run(save) }}>
    <fieldset disabled={busy} className="ov-editor">
      {row?.route.error && <p role="alert">{row.route.error}</p>}
      <section className="ov-provider-section">
        <strong>{t('connectionSettings')}</strong>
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
        {retries.length > 0 && <details><summary>{t('retryPolicy')}</summary>
          <select aria-label={t('retryPolicy')} value={mode} onChange={e => setMode(e.target.value)}>
            <option value="">{t('automatic')}</option>
            {retries.map(value => <option key={value} value={value}>{value === 'normal' ? t('retryNormal')
              : value === 'always' ? t('retryAlways') : value}</option>)}
          </select></details>}
      </section>
      {(acceptsKey || row?.credential?.configured || row?.route.nativeAuth?.oauth) && <section className="ov-provider-section">
        <div className="ov-heading"><strong>{t('accountChoice')}</strong>
          {row?.credential?.configured && <span className="ov-credential-state">{t('credentialSaved')}
            {row.credential.writable && text(data.apiKeyEnv) && <button type="button"
              onClick={() => setConfirm('clear')}>{t('removeKey')}</button>}
          </span>}
        </div>
        <div className="ov-pair">
          {namedAccount && <label>{t('accountLabel')}<input autoComplete="off" value={label} maxLength={48}
            required={!optional} placeholder={optional ? t('optionalAccount') : undefined}
            onChange={e => setLabel(e.target.value)} /></label>}
          {acceptsKey && <label>{t('accountKey')}<input type="password" required={keyRequired} autoComplete="off"
            placeholder={editing ? t('keepCredential') : id ? ref : ''} value={secret}
            onChange={e => { setSecret(e.target.value); setFound(undefined) }} /></label>}
        </div>
        {row?.route.nativeAuth?.oauth && <p>{t('useAccount')}</p>}
      </section>}
      {!canEditModels && <p>{t(entryModels ? 'entryModelHint' : 'overrideHint')}</p>}
      {canEditModels && <section className="ov-provider-section">
        <div className="ov-heading"><strong>{t('modelName')} · {models.length}</strong>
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
          <div className="ov-heading">
            <strong>{t('modelName')} {index + 1}</strong>
            <button className="ov-delete" type="button"
              onClick={() => updateModels(models.filter((_, i) => i !== index))}>{t('deleteModel')}</button>
          </div>
          <div className="ov-pair">
            <label>{t('modelId')}<input aria-label={t('modelId') + ' ' + (index + 1)} required value={text(model.id)}
              onChange={e => update(index, 'id', e.target.value)} /></label>
            <label>{t('serviceName')}<input aria-label={t('serviceName') + ' ' + (index + 1)} value={text(model.name)}
              onChange={e => update(index, 'name', e.target.value)} /></label>
          </div>
          <div className="ov-pair">
            {(['contextWindow', 'maxTokens'] as const).map(field => <label key={field}>
              {t(field === 'contextWindow' ? 'capacity' : 'maxOutput')}
              <input type="number" min="1" step="1" aria-label={t(field === 'contextWindow' ? 'capacity' : 'maxOutput') + ' ' + (index + 1)}
                value={typeof model[field] === 'number' ? model[field] : ''}
                onChange={e => update(index, field, e.target.value ? Number(e.target.value) : '')} />
            </label>)}
          </div>
          <ReasoningOptions t={t} levels={supported} api={apiOf(model)} mode={adaptiveOverride(model)}
            changeMode={value => update(index, 'compat', thinkingCompat(model, value) ?? '')}
            value={model.reasoningEfforts} change={value => update(index, 'reasoningEfforts', value ?? '')} />
          <details>
            <summary>{t('advanced')}</summary>
            <InputTypes t={t} inherit={piRoute}
              inputs={Array.isArray(model[inputField]) ? model[inputField] : piRoute ? [] : ['text']}
              change={next => update(index, inputField, next)} />
          </details>
        </div>)}
      </section>}
      {error && <p role="alert">{error}</p>}
      <div className="ov-actions ov-provider-footer">
        {row?.removable && <button type="button" className="ov-delete" onClick={() => setConfirm('remove')}>{t('removeProvider')}</button>}
        <button type="button" onClick={close}>{t('cancel')}</button>
        <button type="submit" className="ov-primary">{t(editing ? 'accountSave' : 'addService')}</button>
      </div>
    </fieldset>
  </form>
}
