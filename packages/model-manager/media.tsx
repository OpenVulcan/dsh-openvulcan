import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import { WebProviders, type WebSettings } from './web-providers.tsx'
import { MediaManifest } from './media-manifest.tsx'
import { ProviderIcon } from './icon.tsx'
import { useEffect, useState } from 'react'
import { catalogPath } from '../model-catalog/routes.ts'
import { mediaIcons, Modality } from './modality.tsx'
import type { MediaModel, MediaProvider } from '../media/catalog.ts'
import { activeMedia, mediaAdmitted } from '../core/catalog.ts'
import type { Snapshot } from '../harness/settings.ts'
import { SearchIcon, useModelSelection, type Batch } from './library.tsx'
import { mediaGroups, mediaLabels, mediaTree, type MediaNode } from './media-tree.ts'
import type { Translate } from './locales.ts'

interface Props {
  t: Translate
  view: Snapshot
  busy: boolean
  web?: WebSettings
  speech?: SettingsNamespaceView
  selectSpeaker(ns: SettingsNamespaceView, value: string): Promise<void>
  batch: Batch
  admission: Batch
  connect(id: string): (() => void) | undefined
  reload(): Promise<void>
}

function MediaFeatures({ model, t }: { model: MediaModel; t: Translate }) {
  return <span className="vk-mcat-modality-group ov-media-features">
    {model.local?.edit && <Modality icon="edit" label={t('editImage')} />}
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
    {model.local && <span>· {model.local.label} · {model.local.id}</span>}
    {model.local?.usdPerCall !== undefined && <span>· ${model.local.usdPerCall} / {t('perCall')}</span>}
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

function useMediaCatalog(view: Snapshot, speech?: SettingsNamespaceView) {
  const [speakers, setSpeakers] = useState<{ id: string; name: string }[]>([])
  const [providers, setProviders] = useState<MediaProvider[]>()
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
          body: JSON.stringify({ action: 'media', support: true }),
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
  return { providers, speakers, failed, refresh: () => setRefresh(n => n + 1) }
}

export function EntryMedia({ t, view, admission, id, expand }: Pick<Props, 't' | 'view' | 'admission'> & {
  id: string; expand: boolean
}) {
  const { providers, failed, refresh } = useMediaCatalog(view)
  const [state, setState] = useState<{ id: string; open: boolean }>()
  const models = providers?.find(provider => provider.id === id)?.models ?? []
  const rows = models.map(model => ({
    model, key: model.key, visible: mediaAdmitted(view.mediaEntries, view.media, model.key),
    purpose: t(mediaLabels[model.operation ?? 'image_gen']),
  }))
  const eligible = rows.filter(r => !r.model.unavailable || r.visible)
  const scope = JSON.stringify([id, eligible.map(r => r.key)])
  const selection = useModelSelection(t, scope, eligible, admission, t('mediaModels'))
  if (failed) return <p role="alert">{t('catalogError')} <button type="button" onClick={refresh}>{t('retry')}</button></p>
  if (!rows.length) return null
  const expanded = state?.id === id ? state.open : expand
  return <section className="ov-entry-media" aria-label={t('mediaModels')}>
    <button type="button" className="ov-entry-media-heading" aria-expanded={expanded} onClick={() => setState({ id, open: !expanded })}>
      <strong>{t('mediaModels')}</strong>
      <span>{rows.filter(r => r.visible).length} / {rows.length}</span>
      <small>{[...new Set(rows.map(r => r.purpose))].join(' · ')}</small>
      <svg className="ov-chevron" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <path d={expanded ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5'} fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </button>
    {expanded && <>
      <div className="ov-entry-media-actions">{selection.selectAll}{selection.toolbar ?? <small>{t('mediaEntryHint')}</small>}</div>
      <div className="ov-entry-media-rows">
        {rows.map(({ model, key, visible, purpose }) => {
          const disabled = !!model.unavailable && !visible
          return <div className="ov-row" key={key} data-media-entry={key} data-selected={selection.keys.has(key) || undefined}>
            {selection.checkbox(disabled ? [] : [key], t('selectModel') + ' · ' + model.name)}
            <MediaFeatures model={model} t={t} />
            <span className="ov-entry-purpose">{purpose}</span>
            <strong title={model.id}>{model.name}{model.local && ' · ' + model.local.label}</strong>
            {model.unavailable && <small>{t('inactive')}</small>}
            <button type="button" role="switch" className="vk-switch" aria-label={model.name} aria-checked={visible}
              data-state={visible ? 'checked' : 'unchecked'} disabled={admission.locked || disabled}
              onClick={() => admission.apply([key], !visible)} />
          </div>
        })}
      </div>
    </>}
  </section>
}

export function MediaManager({ t, view, busy, web, speech, selectSpeaker, batch, admission, connect, reload }: Props) {
  const { providers, speakers, failed, refresh } = useMediaCatalog(view, speech)
  const selected = speech?.value && typeof speech.value === 'object' && 'defaultProvider' in speech.value
    && typeof speech.value.defaultProvider === 'string' ? speech.value.defaultProvider : ''
  const [support, setSupport] = useState(false)
  const [editor, setEditor] = useState(false)
  const [category, setCategory] = useState<MediaNode>()
  const [providerId, setProviderId] = useState('')
  const [query, setQuery] = useState('')
  const showSpeakers = !!speech && (selected.startsWith('openvulcan/') ||
    speakers.some(s => s.id.startsWith('openvulcan/')))
  const admitted = (m: MediaModel) => mediaAdmitted(view.mediaEntries, view.media, m.key)
  const enabledModels = activeMedia(view.mediaEntries, view.media)
  const configured = (providers ?? []).map(p => ({ ...p, models: p.models.filter(m => !m.unavailable && admitted(m)) }))
    .filter(p => p.models.length)
  const tree = mediaTree(support ? providers ?? [] : configured, enabledModels)
  const active = category ?? Array.from(tree).find(([, node]) => node.total > 0)?.[0]
    ?? (showSpeakers ? 'speech' : 'search')
  const node = tree.get(active)!
  const term = query.trim().toLowerCase()
  const filter = node.providers.some(p => p.id === providerId) ? providerId : ''
  const visible = node.providers.flatMap(provider => {
    if (filter && provider.id !== filter) return []
    return provider.models
      .filter(m => [provider.name, provider.id, m.name, m.id, m.local?.label ?? '', m.local?.id ?? ''].some(s => s.toLowerCase().includes(term)))
      .map(model => ({ provider, model, key: model.key, visible: enabledModels[model.key] === true }))
  })
  const eligible = visible.filter(row => !row.model.unavailable && admitted(row.model))
  const scope = JSON.stringify([support, active, filter, term, eligible.map(row => row.key)])
  const selection = useModelSelection(t, scope, eligible, batch, t(mediaLabels[active]))
  if (failed) return <p role="alert">{t('catalogError')} <button type="button"
    onClick={refresh}>{t('retry')}</button></p>
  if (!providers) return <p>{t('loading')}</p>
  const choose = (id: MediaNode) => { setCategory(id); setQuery(''); setProviderId('') }
  const speaker = active === 'speech' && showSpeakers
  const hint = active === 'speech' || active === 'transcribe' ? t('mediaVoiceHint') : ''
  const webNode = web && (active === 'search' || active === 'fetch')
  const empty = term ? t('noResults') : support ? t('noSupport')
    : webNode || providers.some(p => p.models.some(m => (m.operation ?? 'image_gen') === active))
      ? <button type="button" onClick={() => { choose(active); setSupport(true) }}>{t('supportList')} →</button>
    : configured.length || speaker ? t('mediaEmpty') : t('noMediaProvider')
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
          <div className="ov-media-views vk-ms-scope" role="group" aria-label={t('mediaManager')}>
            {([false, true] as const).map(all => <button key={String(all)} type="button" className="vk-ms-tag-chip"
              data-media-list={all ? 'support' : 'configured'} aria-pressed={support === all} onClick={() => {
                choose(active)
                setSupport(all)
              }}>{t(all ? 'supportList' : 'configuredCount')}</button>)}
          </div>
          <button className="ov-local-open" data-local-media="" type="button" disabled={batch.locked}
            onClick={() => setEditor(true)}>{t('localManifest')}</button>
          {node.total > 0 && <span className="ov-total">{node.active} / {node.total} {t('enabled')}</span>}
        </div>
        {webNode &&
          <WebProviders settings={web} kind={active} disabled={batch.locked} t={t} />}
        {support ? <p>{t('supportHint')}</p> : node.total > 0 && <p>{t('mediaHint')} {node.providers.some(p => p.models.some(m => !m.local)) && hint}</p>}
        {speaker && <label className="ov-actions">{t('readAloudProvider')}
          <select value={selected} disabled={!view.writable || busy}
            onChange={e => void selectSpeaker(speech, e.target.value)}>
            {!speakers.some(s => s.id === selected) && <option disabled value={selected}>{selected} · {t('inactive')}</option>}
            {speakers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <button type="button" disabled={busy} onClick={refresh}>{t('refreshUsage')}</button>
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
        {!!eligible.length && <div className="ov-media-select">
          <label>{selection.selectAll}{!selection.toolbar && <span>{t('selectFiltered')} ({eligible.length})</span>}</label>
          {selection.toolbar}
        </div>}
        {!visible.length && <p role="status">{empty}</p>}
        {visible.map(({ provider, model, key, visible: enabled }) =>
          <div key={key} data-provider={provider.id} data-model={model.id} className="ov-row"
            data-selected={selection.keys.has(key) || undefined}>
            {selection.checkbox(model.unavailable || !admitted(model) ? [] : [key], t('selectModel') + ' · ' + provider.name + ' · ' + model.name)}
            <ProviderIcon id={provider.id} name={provider.name} size={30} />
            <div className="ov-media-model">
              <div className="ov-media-name">
                <span className="ov-media-brand">{provider.name}</span>
                <strong>{model.name}</strong>
                {model.local && <span className="ov-badge">{t('localManifest')}</span>}
                {model.billing && <span className="ov-badge">{t(model.billing === 'plan' ? 'mediaPlan' : 'mediaApi')}</span>}
              </div>
              <ModelInfo model={model} t={t} />
            </div>
            <MediaFeatures model={model} t={t} />
            {model.unavailable ? model.local
              ? <button type="button" disabled={batch.locked} onClick={() => setEditor(true)}>{t('localManifest')}</button>
              : <button type="button" className="ov-connect" data-connect={provider.id}
                disabled={batch.locked || !connect(provider.id)} onClick={connect(provider.id)}>
                ＋ {t('addAccount')}</button>
              : !admitted(model) ? <button type="button" className="ov-connect" data-admit={key}
                disabled={admission.locked} onClick={() => admission.apply([key], true)}>{t('admitMedia')}</button>
              : <button type="button" role="switch" aria-label={model.name} aria-checked={enabled}
              disabled={batch.locked} onClick={() => batch.apply([key], !enabled)} />}
          </div>)}
        {editor && <MediaManifest action={active} t={t} close={() => setEditor(false)} saved={() => {
          setEditor(false)
          // Fetch the changed catalog only via the next settings snapshot. A parallel
          // refresh would expose new switches backed by the previous revision.
          // 等设置版本刷新再拉取新线路，避免新开关使用旧版本写入。
          void reload()
        }} />}
      </article>
    </div>
  </div>
}
