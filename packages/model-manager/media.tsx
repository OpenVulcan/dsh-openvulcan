import { ProviderIcon } from './icon.tsx'
import { useEffect, useState } from 'react'
import { catalogPath } from '../model-catalog/routes.ts'
import type { MediaProvider } from '../media/catalog.ts'
import type { Snapshot } from '../harness/settings.ts'
import type { Translate } from './locales.ts'

interface Props {
  t: Translate
  view: Snapshot
  busy: boolean
  toggle(key: string, value: boolean): Promise<void>
}

export function MediaManager({ t, view, busy, toggle }: Props) {
  const [providers, setProviders] = useState<MediaProvider[]>()
  const [expanded, setExpanded] = useState('')
  const [failed, setFailed] = useState(false)
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setFailed(false)
    void (async () => {
      try {
        const response = await fetch(catalogPath, {
          method: 'POST', cache: 'no-store', redirect: 'error', signal,
          headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'media' }),
        })
        if (!response.ok) throw new Error()
        const next: MediaProvider[] = await response.json()
        if (!signal.aborted) setProviders(next)
      } catch {
        if (!signal.aborted) {
          setProviders(undefined)
          setFailed(true)
        }
      }
    })()
    return () => controller.abort()
  }, [view, refresh])
  if (failed) return <p role="alert">{t('catalogError')} <button type="button"
    onClick={() => setRefresh(refresh + 1)}>{t('retry')}</button></p>
  if (!providers) return <p>{t('loading')}</p>
  if (!providers.length) return <p>{t('noMediaProvider')}</p>
  return <div className="ov-directory ov-media">
    <p>{t('mediaHint')}</p>
    {providers.map(provider => {
      const open = expanded === provider.id
      const count = provider.models.filter(model => view.media[model.key] === true).length
      return <article key={provider.id} data-provider={provider.id}>
        <button type="button" className="ov-head" aria-expanded={open}
          onClick={() => setExpanded(open ? '' : provider.id)}>
          <svg className="ov-chevron" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d={open ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5'} fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
          <ProviderIcon id={provider.id} name={provider.name} /><strong>{provider.name}</strong>
          <span className="ov-badge">{t('imageModels')}</span>
          <span className="ov-total">{count} / {provider.models.length} {t('enabled')}</span>
        </button>
        {open && provider.models.map(model => {
          const enabled = view.media[model.key] === true
          const price = model.pricing
          return <div key={model.key} data-model={model.id} className="ov-row">
            <div>
              <strong>{model.name}</strong>
              <small>{model.id} · {model.actions.map(a => t(a === 'generate' ? 'generateImage' : 'editImage')).join(' / ')}</small>
              {price && <small>{t('textIn')} ${price.textInput} · {t('imageIn')} ${price.imageInput} · {t('imageOut')} ${price.imageOutput} {t('perMillion')}</small>}
            </div>
            <button type="button" role="switch" aria-label={model.name} aria-checked={enabled}
              disabled={busy || !view.writable} onClick={() => void toggle(model.key, !enabled)} />
          </div>
        })}
      </article>
    })}
  </div>
}
