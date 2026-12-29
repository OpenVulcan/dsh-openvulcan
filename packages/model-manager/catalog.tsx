import { ProviderIcon } from './icon.tsx'
import { useEffect, useRef, useState } from 'react'
import type { CatalogInfo, Provider } from '../model-catalog/runtime.ts'
import { catalogPath, maxImportBytes } from '../model-catalog/routes.ts'
import { mediaLabels } from './media-tree.ts'
import type { Translate } from './locales.ts'

async function requestCatalog(body: object): Promise<CatalogInfo> {
  const result = await fetch(catalogPath, {
    method: 'POST', cache: 'no-store', redirect: 'error',
    headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!result.ok) throw new Error('Model catalog unavailable.')
  return result.json()
}

function MediaDirectory({ provider, t }: { provider: Provider; t: Translate }) {
  const rows = (provider.media ?? []).flatMap(entry => entry.models.map(model => ({
    key: entry.providerId + '/' + model.action + '/' + model.id,
    providerId: entry.providerId, id: model.id, name: model.name, purpose: t(mediaLabels[model.action]),
  })))
  const images = provider.images
  for (const item of provider.utilities ?? []) {
    rows.push({ key: item.kind + '/' + item.id, providerId: provider.provider, id: item.id, name: item.name,
      purpose: t(item.kind) })
  }
  if (images) for (const model of images.models) {
    rows.push({ key: 'images/' + model.id, providerId: images.binding.providerId, id: model.id, name: model.name,
      purpose: model.actions.map(action => t(action === 'edit' ? 'editImage' : 'generateImage')).join(' · ') })
  }
  if (!rows.length) return null
  return <details className="ov-directory-media">
    <summary>{t('mediaModels')} · {rows.length}</summary>
    {rows.map(row => <div className="ov-row" key={row.key}
      data-catalog-media={row.id} data-media-service={row.providerId}>
      <span><strong>{row.name}</strong><small>{row.providerId} · {row.id}</small></span>
      <span>{row.purpose}</span>
    </div>)}
  </details>
}

export function ModelCatalog({ t }: { t: Translate }) {
  const [info, setInfo] = useState<CatalogInfo>()
  const [expanded, setExpanded] = useState<string>()
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const sequence = useRef(0)

  async function run(action: 'status' | 'update' | 'install' | 'import', id?: string, source?: File) {
    const current = ++sequence.current
    setPending(true)
    setError('')
    setNotice('')
    try {
      if (source && source.size > maxImportBytes) throw new Error()
      const snapshot = source && JSON.parse(await source.text())
      const next = await requestCatalog({ action, id, snapshot })
      if (sequence.current !== current) return
      setInfo(next)
      if (next.issue === 'catalogMissing') setNotice(t(next.issue))
      else if (next.issue) setError(t(next.issue === 'storage' ? 'catalogStorage' : next.issue))
      else if (action !== 'status') setNotice(t(action === 'import' ? 'imported' : 'updated'))
    } catch {
      if (sequence.current === current) setError(t(action === 'import' ? 'invalid' : 'catalogError'))
    } finally {
      if (sequence.current === current) setPending(false)
    }
  }

  useEffect(() => {
    void run('status')
    return () => { sequence.current++ }
  }, [])

  return <div className="ov-directory" aria-busy={pending}>
    <div className="ov-heading">
      <strong>{t('directory')}</strong>
      {info && <small>v{info.version} · {t('interfaceLevel')} {info.toolVersion}</small>}
    </div>
    <div className="ov-actions">
      <button type="button" className="ov-primary" disabled={pending}
        onClick={() => void run('update')}>{t('downloadCatalog')}</button>
      <button type="button" disabled={pending} onClick={() => file.current?.click()}>{t('importCatalog')}</button>
      <input type="file" hidden ref={file} accept=".json,application/json" onChange={event => {
        const selected = event.target.files?.[0]
        event.target.value = ''
        if (selected) void run('import', undefined, selected)
      }} />
    </div>
    <p>{t('catalogHint')}</p>
    {pending && <p>{t('loading')}</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {info?.providers.map(({ id, descriptor, installed, compatible, changes }) => {
      const range = descriptor.tool
      const open = id === expanded
      return <article key={id} data-provider={id}>
        <div className="ov-directory-head">
          <button type="button" className="ov-directory-toggle" aria-expanded={open}
            onClick={() => setExpanded(open ? undefined : id)}>
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M6 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="1.5" />
            </svg>
            <ProviderIcon id={id} name={descriptor.name} /><strong>{descriptor.name}</strong>
            <span className="ov-badge">{t('interfaceLevel')} {range.min}{range.max ? '–' + range.max : '+'}</span>
            <small className="ov-total">
              {installed && t('installed') + ' ' + installed.version}
              {installed?.version !== descriptor.version && (installed ? ' · ' : '') + t('latest') + ' ' + descriptor.version}
            </small>
          </button>
          {compatible && !installed && <div className="ov-actions"><button type="button" disabled={pending}
            onClick={() => void run('install', id)}>{t('installProvider')}</button></div>}
        </div>
        {open && <div className="ov-directory-body">
          {!compatible && <p>{t('incompatible')}</p>}
          {changes && <p>{t('changes')} +{changes.added.length} / −{changes.removed.length} / Δ{changes.changed.length}</p>}
          {!!installed?.usage?.length && <p>{t('usage')} · {installed.usage.map(u => u.providerId).join(' · ')}</p>}
          {installed && <MediaDirectory provider={installed} t={t} />}
          {installed?.entries.map(entry => <div key={entry.id} data-catalog-entry={entry.id}>
            <p>{entry.binding.providerId} · {t(entry.binding.kind === 'native' ? 'native' : 'independent')} · {entry.models.length}</p>
            {entry.models.map(model => <div key={model.id} className="ov-row" data-catalog-model={model.id}>
              <span><strong>{model.name}</strong><small>{model.id} · {model.contextWindow.toLocaleString()} / {model.maxContextWindow.toLocaleString()}
                {model.maxOutputTokens && ' · ' + t('output') + ' ' + model.maxOutputTokens.toLocaleString()}</small></span>
            </div>)}
          </div>)}
        </div>}
      </article>
    })}
  </div>
}
