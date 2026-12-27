import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import { ProviderIcon } from './icon.tsx'
import { useEffect, useState } from 'react'
import { catalogPath } from '../model-catalog/routes.ts'
import type { MediaProvider } from '../media/catalog.ts'
import type { Snapshot } from '../harness/settings.ts'
import { SearchIcon } from './library.tsx'
import { mediaGroups, mediaLabels, mediaTree, type MediaNode } from './media-tree.ts'
import type { Translate } from './locales.ts'

interface Props {
  t: Translate
  view: Snapshot
  busy: boolean
  speech?: SettingsNamespaceView
  selectSpeaker(ns: SettingsNamespaceView, value: string): Promise<void>
  toggle(key: string, value: boolean): Promise<void>
}

const icons: Record<MediaNode, string> = {
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6',
  fetch: 'M13 3H4v16h6M4 8h9m4 1v12m-4-4 4 4 4-4',
  vision: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Zm13 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  video_read: 'M3 5h18v14H3Zm7 4 5 3-5 3Z',
  audio_read: 'M3 10v4m4-7v10m5-14v18m5-14v10m4-7v4',
  image_gen: 'M12 4H3v16h17v-9M3 17l5-5 4 4 3-3 5 5M18 2v6m-3-3h6',
  video_gen: 'M3 6h12v12H3Zm12 4 6-3v10l-6-3',
  speech: 'M3 9h4l5-4v14l-5-4H3Zm13 0q3 3 0 6m3-9q5 6 0 12',
  transcribe: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0Zm-3 6a6 6 0 0 0 12 0m-6 6v3M9 21h6',
}

export function MediaManager({ t, view, busy, speech, selectSpeaker, toggle }: Props) {
  const [speakers, setSpeakers] = useState<{ id: string; name: string }[]>([])
  const selected = speech?.value && typeof speech.value === 'object' && 'defaultProvider' in speech.value
    && typeof speech.value.defaultProvider === 'string' ? speech.value.defaultProvider : ''
  const [providers, setProviders] = useState<MediaProvider[]>()
  const [category, setCategory] = useState<MediaNode>()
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
  if (failed) return <p role="alert">{t('catalogError')} <button type="button"
    onClick={() => setRefresh(refresh + 1)}>{t('retry')}</button></p>
  if (!providers) return <p>{t('loading')}</p>
  const showSpeakers = !!speech && (selected.startsWith('openvulcan/') ||
    speakers.some(s => s.id.startsWith('openvulcan/')))
  const tree = mediaTree(providers, view.media)
  const active = category ?? Array.from(tree).find(([, node]) => node.total > 0)?.[0]
    ?? (showSpeakers ? 'speech' : 'search')
  const node = tree.get(active)!
  const term = query.trim().toLowerCase()
  const visible = node.providers.flatMap(provider => {
    const models = provider.models.filter(m => [provider.name, provider.id, m.name, m.id].some(s => s.toLowerCase().includes(term)))
    return models.length ? [{ ...provider, models }] : []
  })
  const choose = (id: MediaNode) => { setCategory(id); setQuery('') }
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
                    <path d={icons[id]} />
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
        </div>}
        {!visible.length && <p role="status">{empty}</p>}
        {visible.map(provider => <section key={provider.id} data-provider={provider.id} className="vk-ms-section">
          <h3 className="ov-heading"><ProviderIcon id={provider.id} name={provider.name} />{provider.name}</h3>
          {provider.models.map(model => {
            const enabled = view.media[model.key] === true
            const price = model.pricing
            return <div key={model.key} data-model={model.id} className="ov-row">
              <div>
                <strong>{model.name}</strong>
                {model.billing && <span className="ov-badge">{t(model.billing === 'plan' ? 'mediaPlan' : 'mediaApi')}</span>}
                <small>{model.id}{!!model.actions.length && ' · ' + model.actions.map(a =>
                  t(a === 'generate' ? 'generateImage' : 'editImage')).join(' / ')}</small>
                {price && <small>{t('textIn')} ${price.textInput} · {t('imageIn')} ${price.imageInput} · {t('imageOut')} ${price.imageOutput} {t('perMillion')}</small>}
              </div>
              <button type="button" role="switch" aria-label={model.name} aria-checked={enabled}
                disabled={busy || !view.writable} onClick={() => void toggle(model.key, !enabled)} />
            </div>
          })}
        </section>)}
      </article>
    </div>
  </div>
}
