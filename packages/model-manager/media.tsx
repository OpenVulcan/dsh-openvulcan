import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import { ProviderIcon } from './icon.tsx'
import { useEffect, useState } from 'react'
import { catalogPath } from '../model-catalog/routes.ts'
import { mediaIcons, Modality } from './modality.tsx'
import type { MediaModel, MediaProvider } from '../media/catalog.ts'
import type { Snapshot } from '../harness/settings.ts'
import { SearchIcon, useModelSelection, type Batch } from './library.tsx'
import { mediaGroups, mediaLabels, mediaTree, type MediaNode } from './media-tree.ts'
import type { Translate } from './locales.ts'

interface Props {
  t: Translate
  view: Snapshot
  busy: boolean
  speech?: SettingsNamespaceView
  selectSpeaker(ns: SettingsNamespaceView, value: string): Promise<void>
  batch: Batch
}

function MediaFeatures({ model, t }: { model: MediaModel; t: Translate }) {
  return <span className="vk-mcat-modality-group ov-media-features">
    {model.operation && <Modality icon={model.operation} label={t(mediaLabels[model.operation])} />}
    {model.actions.map(action => action === 'generate'
      ? <Modality key={action} icon="image_gen" label={t('generateImage')} />
      : <Modality key={action} icon="edit" label={t('editImage')} />)}
  </span>
}

function ModelInfo({ model, t }: { model: MediaModel; t: Translate }) {
  const price = model.pricing
  return <div className="ov-media-info">
    <span>{model.id}</span>
    {price && <span className="ov-media-price">
      <span className="vk-mcat-modality-group">
        <Modality icon="down" />
        <Modality icon="text" label={t('textIn')} />${price.textInput}
        <Modality icon="image" label={t('imageIn')} />${price.imageInput}
      </span>
      <span className="vk-mcat-modality-group">
        <Modality icon="up" />
        <Modality icon="image" label={t('imageOut')} />${price.imageOutput}
      </span>
      <span>{t('perMillion')}</span>
    </span>}
  </div>
}

export function MediaManager({ t, view, busy, speech, selectSpeaker, batch }: Props) {
  const [speakers, setSpeakers] = useState<{ id: string; name: string }[]>([])
  const selected = speech?.value && typeof speech.value === 'object' && 'defaultProvider' in speech.value
    && typeof speech.value.defaultProvider === 'string' ? speech.value.defaultProvider : ''
  const [providers, setProviders] = useState<MediaProvider[]>()
  const [category, setCategory] = useState<MediaNode>()
  const [providerId, setProviderId] = useState('')
  const [query, setQuery] = useState('')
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
        if (speech) {
          const result = await fetch(catalogPath, {
            method: 'POST', cache: 'no-store', redirect: 'error', signal,
            headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'speakers' }),
          })
          if (!result.ok) throw new Error()
          const choices = await result.json()
          if (!signal.aborted) setSpeakers(choices)
        }
      } catch {
        if (!signal.aborted) {
          setProviders(undefined)
          setFailed(true)
        }
      }
    })()
    return () => controller.abort()
  }, [view, refresh, speech])
  const showSpeakers = !!speech && (selected.startsWith('openvulcan/') ||
    speakers.some(s => s.id.startsWith('openvulcan/')))
  const tree = mediaTree(providers ?? [], view.media)
  const active = category ?? Array.from(tree).find(([, node]) => node.total > 0)?.[0]
    ?? (showSpeakers ? 'speech' : 'search')
  const node = tree.get(active)!
  const term = query.trim().toLowerCase()
  const filter = node.providers.some(p => p.id === providerId) ? providerId : ''
  const visible = node.providers.flatMap(provider => {
    if (filter && provider.id !== filter) return []
    return provider.models
      .filter(m => [provider.name, provider.id, m.name, m.id].some(s => s.toLowerCase().includes(term)))
      .map(model => ({ provider, model, key: model.key, visible: view.media[model.key] === true }))
  })
  const scope = JSON.stringify([active, filter, term, visible.map(row => row.key)])
  const selection = useModelSelection(t, scope, visible, batch, t(mediaLabels[active]))
  if (failed) return <p role="alert">{t('catalogError')} <button type="button"
    onClick={() => setRefresh(refresh + 1)}>{t('retry')}</button></p>
  if (!providers) return <p>{t('loading')}</p>
  const choose = (id: MediaNode) => { setCategory(id); setQuery(''); setProviderId('') }
  const speaker = active === 'speech' && showSpeakers
  const hint = active === 'search' ? t('mediaSearchHint')
    : active === 'speech' || active === 'transcribe' ? t('mediaVoiceHint') : ''
  const empty = term ? t('noResults') : active === 'fetch' ? t('mediaFetchHint')
    : providers.length || speaker ? t('mediaEmpty') : t('noMediaProvider')
  return <div className="ov-library ov-media vk-ms-shell">
    <div className="vk-ms-body">
      <aside className="vk-ms-rail">
        <div className="vk-ms-rail-sections">
          <select aria-label={t('mediaManager')} value={active} onChange={e => choose(e.target.value as MediaNode)}>
            {mediaGroups.map(group => <optgroup key={group.title} label={t(group.title)}>
              {group.items.map(id => <option key={id} value={id}>{t(mediaLabels[id])} · {tree.get(id)!.total}</option>)}
            </optgroup>)}
          </select>
          <nav aria-label={t('mediaManager')}>
            {mediaGroups.map(group => <div key={group.title} className="ov-media-group" role="group" aria-label={t(group.title)}>
              <h3>{t(group.title)}</h3>
              {group.items.map(id => {
                const { active: on, total } = tree.get(id)!
                return <button key={id} type="button" data-media-node={id}
                  className={'vk-ms-rail-row' + (active === id ? ' active' : '')}
                  aria-pressed={active === id} onClick={() => choose(id)}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d={mediaIcons[id]} />
                  </svg>
                  <span>{t(mediaLabels[id])}</span>
                  <small>{total ? on + ' / ' + total : '—'}</small>
                </button>
              })}
            </div>)}
          </nav>
        </div>
      </aside>
      <article key={active} className="vk-ms-main" data-media-view={active}>
        <div className="ov-head vk-ms-head vk-ms-head-title">
          <h2>{t(mediaLabels[active])}</h2>
          {node.total > 0 && <span className="ov-total">{node.active} / {node.total} {t('enabled')}</span>}
        </div>
        {node.total > 0 && <p>{t('mediaHint')} {hint}</p>}
        {speaker && <label className="ov-actions">{t('readAloudProvider')}
          <select value={selected} disabled={!view.writable || busy}
            onChange={e => void selectSpeaker(speech, e.target.value)}>
            {!speakers.some(s => s.id === selected) && <option disabled value={selected}>{selected} · {t('inactive')}</option>}
            {speakers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button type="button" disabled={busy} onClick={() => setRefresh(refresh + 1)}>{t('refreshUsage')}</button>
        </label>}
        {node.total > 0 && <div className="ov-catalog-filters">
          <label className="vk-mcat-search"><SearchIcon />
            <input type="search" value={query} aria-label={t('mediaQuery')} placeholder={t('mediaQuery')}
              onChange={e => setQuery(e.target.value)} />
          </label>
          {node.providers.length > 1 && <select aria-label={t('switchTo')} value={filter}
            onChange={e => setProviderId(e.target.value)}>
            <option value="">{t('allProviders')}</option>
            {node.providers.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>}
        </div>}
        {!!visible.length && <div className="ov-media-select">
          <label>{selection.selectAll}{!selection.toolbar && <span>{t('selectFiltered')} ({visible.length})</span>}</label>
          {selection.toolbar}
        </div>}
        {!visible.length && <p role="status">{empty}</p>}
        {visible.map(({ provider, model, key, visible: enabled }) =>
          <div key={key} data-provider={provider.id} data-model={model.id} className="ov-row"
            data-selected={selection.keys.has(key) || undefined}>
            {selection.checkbox([key], t('selectModel') + ' · ' + provider.name + ' · ' + model.name)}
            <ProviderIcon id={provider.id} name={provider.name} size={30} />
            <div className="ov-media-model">
              <div className="ov-media-name">
                <span className="ov-media-brand">{provider.name}</span>
                <strong>{model.name}</strong>
                {model.billing && <span className="ov-badge">{t(model.billing === 'plan' ? 'mediaPlan' : 'mediaApi')}</span>}
              </div>
              <ModelInfo model={model} t={t} />
            </div>
            <MediaFeatures model={model} t={t} />
            <button type="button" role="switch" aria-label={model.name} aria-checked={enabled}
              disabled={batch.locked} onClick={() => batch.apply([key], !enabled)} />
          </div>)}
      </article>
    </div>
  </div>
}
