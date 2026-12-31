import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import { WebProviders, type WebSettings } from './web-providers.tsx'
import { MediaManifest } from './media-manifest.tsx'
import { ProviderIcon } from './icon.tsx'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { MediaLoading } from './media-loading.tsx'
import type { MediaDirectory } from './media-directory.ts'
import { mediaIcons, Modality } from './modality.tsx'
import type { MediaModel } from '../media/catalog.ts'
import { aiSelected, nativeMediaKey, needsAiSelection } from '../media/selection.ts'
import type { Snapshot } from '../harness/settings.ts'
import { SearchIcon } from './library.tsx'
import { designCredits, formatLimits } from '../media/design-plans.ts'
import { mediaGroups, mediaLabels, mediaTree, type MediaNode } from './media-tree.ts'
import type { Translate } from './locales.ts'

interface Props {
  t: Translate
  view: Snapshot
  media: MediaDirectory
  busy: boolean
  web?: WebSettings
  speech?: SettingsNamespaceView
  selectSpeaker(ns: SettingsNamespaceView, value: string, previous: string): Promise<void>
  transcription?: SettingsNamespaceView
  initial?: MediaNode
  accounts: Readonly<Record<string, string>>
  chooseAccount(key: string, account: string): void
  select(action: MediaNode, key: string, change: 'default' | 'include' | 'exclude'): Promise<void>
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
    {model.unverified && <span>· {t('mediaUnverified')}</span>}
    {model.generation && <span>· {model.generation.resolutions.join(' / ')}
      {model.generation.duration && ' · ' + [...new Set(model.generation.duration)].join('–') + 's'}</span>}
    {model.generation?.limits && <details>
      <summary>{t('designOffer')}</summary>
      <span>{formatLimits(model.generation.limits)} · {t('designCharges')} </span>
      {model.designOffer && <a href={designCredits} target="_blank" rel="noreferrer">OpenDesign ↗</a>}
    </details>}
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

const emptyTree = mediaTree([])

function useMediaCatalog(media: MediaDirectory, voice = false) {
  const state = useSyncExternalStore(media.subscribe, media.snapshot)
  useEffect(() => media.watch(voice), [media, voice])
  return state
}

export function EntryMedia({ t, media, id, open }: Pick<Props, 't' | 'media'> & { id: string; open(action: MediaNode): void }) {
  const { directory, failed } = useMediaCatalog(media)
  const providers = directory?.providers
  const [expanded, setExpanded] = useState(false)
  const models = providers?.find(provider => provider.id === id)?.models ?? []
  if (failed) return <p role="alert">{t('catalogError')} <button type="button" onClick={media.refresh}>{t('retry')}</button></p>
  if (!models.length) return null
  return <section className="ov-entry-media" aria-label={t('mediaModels')}>
    <button type="button" className="ov-entry-media-heading" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <strong>{t('mediaModels')}</strong>
      <span>{models.length}</span>
      <small>{[...new Set(models.map(m => t(mediaLabels[m.operation ?? 'image_gen'])))].join(' · ')}</small>
      <svg className="ov-chevron" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <path d={expanded ? 'M3 6l5 5 5-5' : 'M6 3l5 5-5 5'} fill="none" stroke="currentColor" strokeWidth="1.5" />
      </svg>
    </button>
    {expanded && <div className="ov-entry-media-rows">
      {models.map(model => {
        const action = model.operation ?? 'image_gen'
        return <button type="button" className="ov-row" key={model.key} data-media-entry={model.key}
          onClick={() => open(action)} title={t('mediaManager') + ' · ' + model.id}>
          <MediaFeatures model={model} t={t} />
          <span className="ov-entry-purpose">{t(mediaLabels[action])}</span>
          <strong>{model.name}{model.local && ' · ' + model.local.label}
            {model.unverified && <small> · {t('mediaUnverified')}</small>}
            {model.generation && <small> · {model.generation.resolutions.join(' / ')}</small>}</strong>
          {model.unavailable && <small>{t('inactive')}</small>}
          <span aria-hidden="true">›</span>
        </button>
      })}
    </div>}
  </section>
}

export function MediaManager({ t, media, view, busy, web, speech, transcription, selectSpeaker, initial, select, connect,
  reload, accounts, chooseAccount }: Props) {
  const { directory, step, voices = {}, failed, voicePending, voiceFailed } = useMediaCatalog(media, !!speech || !!transcription)
  const locked = busy || !view.writable || !!step
  const [support, setSupport] = useState(false)
  const [editor, setEditor] = useState(false)
  const [category, setCategory] = useState<MediaNode | undefined>(initial)
  const [providerId, setProviderId] = useState('')
  const [query, setQuery] = useState('')
  const providers = directory?.providers
  const tree = (support ? directory?.support : directory?.available) ?? emptyTree
  const active = category ?? Array.from(tree).find(([, node]) => node.available > 0)?.[0] ?? 'search'
  const node = tree.get(active)!
  const voice = active === 'speech' ? speech : active === 'transcribe' ? transcription : undefined
  const speakers = active === 'speech' ? voices.textToSpeech?.providers : voices.speechToText?.providers
  const config = transcription?.value as { defaultProvider?: string } | undefined
  const selected = (active === 'speech' ? voices.textToSpeech?.selected : active === 'transcribe' ? config?.defaultProvider : '') ?? ''
  const auto = active === 'transcribe' && voices.speechToText?.automatic
  const webNode = web && (active === 'search' || active === 'fetch')
  const native = nativeMediaKey(webNode ? (web.ns.value as Record<string, string>)[active + 'Provider'] : selected)
  const preferred = view.mediaPreferences?.[active] ?? ''
  const legacySpeech = active === 'speech' && [native, preferred].some(key =>
    key && /^minimax(?:-cn)?\/media\/speech\/speech-(?:2\.6|02)$/.test(key) &&
    !node.providers.some(p => p.models.some(m => m.key === key)))
  const candidates = node.providers.flatMap(provider => provider.models.filter(m => !m.unavailable &&
    needsAiSelection(provider.id, active, m.local))
    .map(m => ({ key: m.key, label: [provider.name, m.name, m.local?.label, m.local?.id,
      m.unverified && t('mediaUnverified')].filter(Boolean).join(' · ') })))
  const checked = (key: string) => aiSelected(key, active, view.mediaExcluded, view.mediaPreferences)
  const included = candidates.filter(m => checked(m.key)).length
  const term = query.trim().toLowerCase()
  const filter = node.providers.some(p => p.id === providerId) ? providerId : ''
  const visible = node.providers.flatMap(provider => {
    if (filter && provider.id !== filter) return []
    return provider.models
      .filter(m => [provider.name, provider.id, m.name, m.id, m.local?.label ?? '', m.local?.id ?? ''].some(s => s.toLowerCase().includes(term)))
      .map(model => ({ provider, model, key: model.key }))
  })
  const choose = (id: MediaNode) => { setCategory(id); setQuery(''); setProviderId('') }
  const empty = !providers ? null : term ? t('noResults') : support ? t('noSupport')
    : webNode || providers.some(p => p.models.some(m => (m.operation ?? 'image_gen') === active))
      ? <button type="button" onClick={() => { choose(active); setSupport(true) }}>{t('supportList')} →</button>
    : providers.some(p => p.models.some(m => !m.unavailable)) || voice ? t('mediaEmpty') : t('noMediaProvider')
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
                const { available, total } = tree.get(id)!
                return <button key={id} type="button" data-media-node={id}
                  className={'vk-ms-rail-row' + (active === id ? ' active' : '')}
                  aria-pressed={active === id} onClick={() => choose(id)}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d={mediaIcons[id]} />
                  </svg>
                  <span>{t(mediaLabels[id])}</span>
                  <small>{total ? support ? available + ' / ' + total : total : '—'}</small>
                </button>
              })}
            </div>)}
          </nav>
        </div>
      </aside>
      <article key={active} className="vk-ms-main" data-media-view={providers ? active : undefined}>
        {(step || (!providers && !failed)) && <MediaLoading t={t} step={step ?? 'mediaLoadCatalog'} />}
        {failed && <p role="alert">{t('catalogError')} <button type="button"
          onClick={media.refresh}>{t('retry')}</button></p>}
        {providers && <>
          <div className="ov-head vk-ms-head vk-ms-head-title">
            <h2>{t(mediaLabels[active])}</h2>
            <div className="ov-media-views vk-ms-scope" role="group" aria-label={t('mediaManager')}>
              {([false, true] as const).map(all => <button key={String(all)} type="button" className="vk-ms-tag-chip"
                data-media-list={all ? 'support' : 'available'} aria-pressed={support === all} onClick={() => {
                  choose(active)
                  setSupport(all)
                }}>{t(all ? 'supportList' : 'availableMedia')}</button>)}
            </div>
            <button className="ov-local-open" data-local-media="" type="button" disabled={locked}
              onClick={() => setEditor(true)}>{t('localManifest')}</button>
            <button className="ov-media-refresh" type="button" disabled={busy || !!step} onClick={() => { media.refresh(); web?.registry.refresh() }}>
              {t('refreshUsage')}</button>
            {node.total > 0 && <span className="ov-total">{support || !candidates.length
              ? t('availableMedia') + ' ' + node.available + ' / ' + node.total
              : t('selectionCount').replace('{count}', included + ' / ' + candidates.length)}</span>}
          </div>
          {active === 'transcribe' && <p>{t('transcribeHint')}</p>}
          {active === 'audio_read' && <p>{t('externalAudioHint')}</p>}
          {webNode &&
            <WebProviders settings={web} kind={active} disabled={locked} t={t} />}
          {legacySpeech && <p role="status">{t('reselectMiniMaxVoice')}</p>}
          {voice && voicePending && <MediaLoading t={t} step="mediaLoadVoice" />}
          {voice && voiceFailed && <p role="alert">{t('mediaVoiceHint')} <button type="button"
            onClick={media.invalidateVoice}>{t('retry')}</button></p>}
          {voice && speakers && <div className="ov-web-provider" data-voice-kind={active}>
            <label htmlFor="ov-voice-provider">{t(active === 'speech' ? 'readAloudProvider' : 'transcriptionProvider')}</label>
            <select id="ov-voice-provider" value={selected} disabled={locked || voicePending}
              onChange={e => void selectSpeaker(voice, e.target.value, selected)}>
              {auto && <option value="auto">{t('autoVoice')}</option>}
              {!(auto && selected === 'auto') && !speakers.some(s => s.id === selected) &&
                <option disabled value={selected}>{selected} · {t('inactive')}</option>}
              {speakers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>}
          {(!!candidates.length || preferred) && <div className="ov-web-provider" data-preference={active}>
            <label htmlFor="ov-preferred-model">{t('preferredMedia')}</label>
            <select id="ov-preferred-model" value={preferred} disabled={locked}
              onChange={e => void select(active, e.target.value, 'default')}>
              <option value="">{t('noPreference')}</option>
              {preferred && !candidates.some(m => m.key === preferred) &&
                <option disabled value={preferred}>{t('inactive')}</option>}
              {candidates.map(m => <option key={m.key} value={m.key}>{m.label}</option>)}
            </select>
            <small>{t('preferenceHint')}</small>
          </div>}
          <p>{t(support || !candidates.length ? 'supportHint' : 'mediaHint')}
            {(active === 'speech' || active === 'transcribe') && !(voice && (speakers || voicePending || voiceFailed)) && ' ' + t('mediaVoiceHint')}</p>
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
          {!visible.length && <p role="status">{empty}</p>}
          {visible.map(({ provider, model, key }) =>
            <div key={key} data-provider={provider.id} data-model={model.id} className="ov-row">
              {!support && needsAiSelection(provider.id, active, model.local) &&
                <input type="checkbox" className="vk-check" aria-label={provider.name + ' · ' + model.name}
                checked={checked(key)} disabled={locked}
                onChange={e => void select(active, key, e.target.checked ? 'include' : 'exclude')} />}
              <ProviderIcon id={provider.id} name={provider.name} size={30} />
              <div className="ov-media-model">
                <div className="ov-media-name">
                  <span className="ov-media-brand">{provider.name}</span>
                  <strong>{model.name}</strong>
                  {model.operation === 'video_gen' && model.inputFormats && <Modality icon="image" label={t('imageIn')} />}
                  {model.inputFormats?.map(format => <span className="ov-badge" key={format}>{format.toUpperCase()}</span>)}
                  {model.local && <span className="ov-badge">{t('localManifest')}</span>}
                  {(model.billing === 'plan' || model.billing === 'both') && <span className="ov-badge">{t('mediaPlan')}</span>}
                  {(model.billing === 'api' || model.billing === 'both') && <span className="ov-badge">{t('mediaApi')}</span>}
                </div>
                <ModelInfo model={model} t={t} />
              </div>
              <MediaFeatures model={model} t={t} />
              {!support && model.accounts && needsAiSelection(provider.id, active, model.local) &&
                (model.accounts.length > 1 || accounts[key]) &&
                <select aria-label={t('accountChoice') + ' · ' + model.name} disabled={locked}
                  value={accounts[key] ?? ''} onChange={e => chooseAccount(key, e.target.value)}>
                  <option value="">{t('accountChoice')} · {t('noPreference')}</option>
                  {accounts[key] && !model.accounts.some(a => a.account === accounts[key]) &&
                    <option disabled value={accounts[key]}>{t('inactive')}</option>}
                  {model.accounts.map(a => <option key={a.account} value={a.account}>{a.label}</option>)}
                </select>}
              {model.unavailable ? model.local
                ? <button type="button" disabled={locked} onClick={() => setEditor(true)}>{t('localManifest')}</button>
                : <button type="button" className="ov-connect" data-connect={provider.id}
                  disabled={locked || !connect(provider.id)} onClick={connect(provider.id)}>
                  ＋ {t('addAccount')}</button>
                : active === 'transcribe' && !needsAiSelection(provider.id, active, model.local)
                  ? <span className="ov-badge">{t('transcriptionProvider')}</span>
                  : (preferred || (active !== 'transcribe' && native)) === key && <span className="ov-badge">{t('preferredMedia')}</span>}
            </div>)}
        </>}
        {editor && <MediaManifest action={active} t={t} close={() => setEditor(false)} saved={() => {
          setEditor(false)
          void reload()
        }} />}
      </article>
    </div>
  </div>
}
