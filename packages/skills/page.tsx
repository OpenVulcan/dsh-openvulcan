import { useEffect, useRef, useState } from 'react'
import { SettingsTabs } from '../settings/tabs.tsx'
import { endpoint, type Catalog, type DownloadSettings, type GuideMode, type Mode, type Speeds } from './contracts.ts'
import { resourceName, service, Sources } from './sources.tsx'
import type { SkillText } from './locales.ts'
import genericIcon from 'vulcanskills/assets/default.png'
import codekitIcon from 'vulcanskills/assets/codekit.png'
import { canPrepare, hasStatus, library, states, type Origin, type Row, type Status } from './library.ts'
import { progressType, readSkillResponse, type InstallProgress } from './progress.ts'
import styles from './page.css'

type Request = { action: 'installPrompt'; markdown: string } | { action: 'list' } | { action: 'install'; source: string }
  | { action: 'sources'; settings: DownloadSettings } | { action: 'measure' } | { action: 'prepare'; id: string }
  | { action: 'installOfficial'; id: string; version?: string } | { action: 'checkRelease'; id: string }
  | { action: 'enabled'; id: string; enabled: boolean } | { action: 'uninstall'; id: string }
  | { action: 'guideMode'; id: string; mode: GuideMode }
  | { action: 'packageMode'; id: string; mode: Mode } | { action: 'mode'; id: string; tool: string; mode: Mode }
type Submit = (body: Request) => Promise<void>

function ModeSelect({ label, mode, effective, disabled, guide, t, change }: {
  label: string; mode: Mode | 'mixed'; effective?: Exclude<Mode, 'default'>
  disabled: boolean; guide?: string; t: SkillText; change(mode: Mode): void
}) {
  return <select value={mode} aria-label={label} disabled={disabled} onChange={e => change(e.target.value as Mode)}>
    {mode === 'mixed' && <option value="mixed" disabled>{t('mixed')}</option>}
    <option value="default">{t('default')}{effective ? ' · ' + t(effective) : ''}</option>
    <option value="explicit">{t('explicit')}</option>
    <option value="implicit" disabled={!guide}>{t('implicit')}</option>
  </select>
}

type Registry = 'host' | 'npm' | 'mirror'
const preference = 'openvulcan.skills.registry'
function preferredRegistry(): Registry {
  const saved = localStorage.getItem(preference)
  return saved === 'npm' || saved === 'mirror' ? saved : 'host'
}

function SkillIcon({ row }: { row: Row }) {
  const fallback = !row.skill && row.item?.id === 'openvulcan.codekit' ? codekitIcon : genericIcon
  return <img className="ov-sk-icon" alt="" width="36" height="36" src={row.skill?.icon ?? fallback}
    onError={e => { if (e.currentTarget.src !== genericIcon) e.currentTarget.src = genericIcon }} />
}

function bytes(n: number) {
  if (n < 1024) return n + ' B'
  if (n < 1024 ** 2) return (n / 1024).toFixed(1) + ' KiB'
  return (n / 1024 ** 2).toFixed(1) + ' MiB'
}

type Transfer = InstallProgress & {
  switched?: Extract<InstallProgress, { phase: 'switch' }>
  preparing?: Extract<InstallProgress, { phase: 'prepare' }>
}

function InstallBar({ progress, t }: { progress: Transfer; t: SkillText }) {
  const stage = progress.phase === 'prepare' ? t('prepare') : progress.phase === 'switch' ? t('switched') : t(`phase_${progress.phase}`)
  const active = progress.preparing
  const label = active && progress.phase !== 'refresh'
    ? stage + ' · ' + resourceName(active.resource, t) + ' · ' + service(active.resource, active.source) : stage
  const change = progress.switched
  const download = progress.phase === 'download' ? progress : undefined
  const total = download?.totalBytes ?? 0
  const percent = download && total > 0 && download.receivedBytes <= total
    ? 100 * download.receivedBytes / total : undefined
  const size = download && (bytes(download.receivedBytes) + (percent !== undefined ? ' / ' + bytes(total) : ''))
  const percentage = percent === undefined ? '' : (percent > 0 && percent < 1 ? '<1' : Math.floor(percent)) + '%'
  const [started] = useState(() => performance.now())
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setSeconds(Math.floor((performance.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [started])
  return <div className="ov-sk-progress" data-phase={progress.phase}>
    <div className="ov-sk-progress-info">
      <span role="status">{progress.phase !== 'switch' && label}{change && <b>{t('switched')} · {resourceName(change.resource, t)} · {service(change.resource, change.from)} → {service(change.resource, change.to)}</b>}</span>
      <span>{size}{percentage && <b>{percentage}</b>}
        {seconds > 0 && <time>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</time>}
      </span>
    </div>
    <div role="progressbar" aria-label={label} aria-valuenow={percent} aria-valuetext={percentage ? percentage + ' · ' + size : size}
      aria-valuemin={0} aria-valuemax={100}>
      <div style={percent === undefined ? undefined : { width: percent + '%' }} />
    </div>
  </div>
}

function Entry({ row, t, submit, disabled, progress }: {
  row: Row; t: SkillText; submit: Submit; disabled: boolean; progress?: Transfer
}) {
  const [confirm, setConfirm] = useState(false)
  const [expanded, expand] = useState(false)
  const { id, name, skill, item, origin } = row
  const tools = skill?.tools ?? []
  const { guide, registration, enabled, prompt } = skill ?? {}
  const common = tools[0]?.mode ?? 'default'
  const mode = tools.every(tool => tool.mode === common) ? common : 'mixed'
  const direct = tools.filter(tool => tool.effective === 'explicit').length
  const state = !skill ? 'uninstalled' : enabled ? 'enabled' : 'disabled'
  const version = skill?.version ?? item?.version
  const description = item?.id === 'openvulcan.work' ? t('work') : item?.id === 'openvulcan.codekit' ? t('codekit') : skill?.description
  const installable = item?.supported && !item.legacy && !item.error
  return <article data-id={skill?.id} data-ov-official={item?.id} data-status={state}>
    <header>
      <SkillIcon row={row} />
      <div className="ov-sk-info">
        <div className="ov-sk-meta">
          <strong>{name}</strong>
          <small>{t(prompt ? 'promptSkill' : 'toolSkill')}</small>
          <small>{origin === 'official' ? 'OpenVulcan' : origin === 'npm' ? 'npm' : t(origin)}</small>
          {prompt?.external && <small title={t('snapshot')}>{prompt.detached ? t('detached') : prompt.manual ? t('manualOnly') : 'Bots'}</small>}
          {version && <small>v{version}</small>}
          {item && <small>{item.host ? item.host.toUpperCase() + ' · Python' : t('native')}</small>}
          <small className="ov-sk-status">{t(state)}</small>
          {!!tools.length && <><small>{t('explicit')} {direct}</small><small>{t('implicit')} {tools.length - direct}</small></>}
        </div>
        {description && <p>{description}</p>}
        <small>{id}{item && <> · {item.target}</>}{item?.offline && <> · {t('offline')}</>}
          {skill && !item && <> · {skill.source}</>}</small>
      </div>
      <div className="ov-sk-actions">
        {installable && (!skill || item.update) &&
          <button className="ov-sk-primary" type="button" disabled={disabled}
            onClick={() => submit({ action: 'installOfficial', id, version: item.version })}>
            {progress ? t(skill ? 'updating' : 'installing') : skill ? t('update') + ' · v' + item.version : t('install')}
          </button>}
        {skill && <>
          <button type="button" role="switch" className="vk-switch" data-state={enabled ? 'checked' : 'unchecked'}
            title={prompt?.external ? t('snapshot') : t(state)} aria-label={name} aria-checked={enabled} disabled={disabled || (!!prompt?.manual && !enabled) || (!!skill.error && !enabled)}
            onClick={() => submit({ action: 'enabled', id, enabled: !enabled })} />
          {installable && !item.offline && <button type="button" className="ov-sk-action" title={t('checkRelease')}
            aria-label={t('checkRelease')} disabled={disabled} onClick={() => submit({ action: 'checkRelease', id })}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10a8 8 0 1 0-1 6M20 4v6h-6" /></svg>
          </button>}
          <button type="button" className="ov-sk-action" aria-expanded={expanded}
            title={t(expanded ? 'collapse' : 'expand')} aria-label={t(expanded ? 'collapse' : 'expand')}
            onClick={() => { expand(!expanded); setConfirm(false) }}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
          </button>
        </>}
      </div>
    </header>
    {progress && <InstallBar progress={progress} t={t} />}
    {item?.legacy && <p role="alert">{t('legacyKit')} <code>{item.legacy}</code></p>}
    {item && !item.supported && <p role="alert">{t('unsupported')}</p>}
    {(skill?.error || item?.error) && <p role="alert">{skill?.error || item?.error}</p>}
    {skill && expanded && <div className="ov-sk-details">
      <div className="ov-sk-actions">
        {canPrepare(skill) &&
          <button type="button" disabled={disabled} onClick={() => submit({ action:'prepare', id })}>{t('prepare')}</button>}
        {tools.length > 1 && <label>{t('all')} <ModeSelect label={t('all')} {...{ mode, t, guide, disabled }}
          change={mode => submit({ action: 'packageMode', id, mode })} /></label>}
        {prompt?.external && <p>{t('snapshot')}</p>}
        {(!prompt || prompt.removable) && <button type="button" disabled={disabled} onClick={() => setConfirm(!confirm)}>{t(confirm ? 'cancel' : 'remove')}</button>}
      </div>
      {confirm && <div className="ov-sk-confirm">
        <span>{t('confirm')} <strong>{name}</strong></span>
        <button type="button" disabled={disabled} onClick={() => submit({ action: 'uninstall', id })}>{t('remove')}</button>
      </div>}
      {!prompt && !skill.error && <>
        {!!tools.length && <p>{t('modes')}</p>}
        {guide && registration ? <div className="ov-sk-guide">
          <span>
            <b>SKILL.md</b> <code>/{guide}</code>
            <small data-visibility={!enabled ? 'disabled' : registration.modelInvocable ? 'model' : 'manual'}>
              {t(!enabled ? 'disabled' : registration.modelInvocable ? 'registered' : 'manual')}
            </small>
            {registration.required && <small>{t('needsGuide')}</small>}
          </span>
          <label>{t('guideMode')}
            <select disabled={disabled} value={registration.mode}
              onChange={e => submit({ action: 'guideMode', id, mode: e.target.value as GuideMode })}>
              <option value="default">{t('default')} · {t(registration.packageMode)}</option>
              <option value="auto">{t('auto')}</option>
              <option value="always">{t('always')}</option>
              <option value="manual" disabled={tools.some(tool => tool.effective === 'implicit')}>{t('manual')}</option>
            </select>
          </label>
        </div> : <p>{t('noGuide')}</p>}
        {tools.map(tool => <label className="ov-sk-tool" key={tool.id}>
          <span><b>{tool.id}</b> <small>{tool.runtime}</small><br />{tool.description}
            <code>{tool.effective === 'explicit' ? tool.name : 'vulcan_skills_call · ' + tool.id}</code>
          </span>
          <ModeSelect label={tool.id} mode={tool.mode} effective={tool.mode === 'default' ? tool.effective : undefined}
            {...{ t, guide, disabled }} change={mode => submit({ action: 'mode', id, tool: tool.id, mode })} />
        </label>)}
      </>}
    </div>}
  </article>
}

export function SkillsPage({ t }: { t: SkillText }) {
  const [data, setData] = useState<Catalog>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const [tab, setTab] = useState<'overview' | 'official' | 'add'>('overview')
  const [type, setType] = useState('types')
  const [markdown, setMarkdown] = useState('')
  const [isPrompt, setPrompt] = useState(false)
  const [source, setSource] = useState('')
  const [query, search] = useState('')
  const [status, filter] = useState<Status>('allStates')
  const [origin, setOrigin] = useState<Origin>('origins')
  const [expanded, expand] = useState(false)
  const [speeds, measured] = useState<Speeds>()
  const [pending, setPending] = useState<{ id?: string; progress: Transfer }>()
  function resetFilters() { setType('types'); search(''); filter('allStates'); setOrigin('origins') }
  const current = useRef<AbortController | null>(null)
  const submit: Submit = async body => {
    if (current.current) return
    const controller = current.current = new AbortController()
    const installing = body.action === 'installOfficial' || body.action === 'install'
    const streaming = installing || body.action === 'prepare' || body.action === 'checkRelease'
    let switched: Transfer['switched']
    let preparing: Transfer['preparing']
    const notify = (progress: InstallProgress) => {
      if (progress.phase === 'prepare') preparing = progress
      if (progress.phase === 'switch') {
        switched = progress
        preparing = undefined
      }
      if (controller === current.current) setPending({ id: 'id' in body ? body.id : undefined, progress: { ...progress, switched, preparing } })
    }
    if (streaming) notify({ phase: 'resolve' })
    setBusy(true)
    setError('')
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json',
          Accept: streaming ? progressType : 'application/json' },
        body: JSON.stringify({ ...body, registry: preferredRegistry() }), signal: controller.signal, cache: 'no-store', redirect: 'error',
      })
      const result = await readSkillResponse(response, notify)
      if ('error' in result) throw new Error(result.missingMirror ? t('missingMirror') : result.error)
      if (!response.ok) throw new Error('HTTP ' + response.status)
      if (controller.signal.aborted) return
      setData(result)
      if (result.speeds) measured(result.speeds)
      if (body.action === 'sources') localStorage.removeItem(preference)
      if (installing || body.action === 'installPrompt') {
        setMarkdown('')
        setPrompt(false)
        setTab('overview')
        setSource('')
        resetFilters()
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (controller === current.current) {
        current.current = null
        setBusy(false)
        setPending(undefined)
      }
    }
  }
  useEffect(() => {
    void submit({ action: 'list' })
    return () => { current.current?.abort(); current.current = null }
  }, [])
  const rows = data ? library(data) : []
  const filtered = rows.filter(({ name, id, item, skill, origin: kind }) =>
    (type === 'types' || type === (skill?.prompt ? 'promptSkill' : 'toolSkill')) &&
    (tab === 'official' ? !!item : origin === 'origins' || origin === kind || (origin === 'plugin' && !skill?.prompt)) &&
    [name, id, skill?.description, skill?.source, t(kind), item && 'OpenVulcan', item?.id === 'openvulcan.work' ? t('work') : item && t('codekit'),
      skill?.guide && '/' + skill.guide, ...skill?.tools.map(tool => tool.id) ?? []]
      .some(value => value?.toLowerCase().includes(query.trim().toLowerCase())))
  const visible = filtered.filter(row => hasStatus(row, status))
  const disabled = busy || !data?.writable
  const save = (settings: DownloadSettings) => void submit({ action: 'sources', settings })
  const registryPicker = data && <label className="ov-sk-registry">{t('registry')}
    <select value={data.settings.preset} aria-label={t('registry')} disabled={disabled}
      onChange={e => save({ ...data.settings, preset: e.target.value as Registry })}>
      <option value="host">{t('recommended')} · {t('host')}{data.resolved && data.settings.preset === 'host' ? ' (' + t(data.resolved) + ')' : ''}</option>
      <option value="npm">{t('officialSource')}</option>
      <option value="mirror">{t('localMirror')}</option>
    </select>
  </label>
  return <section data-ov-skills="" aria-busy={busy && !pending}>
    <style>{styles}</style>
    <SettingsTabs label={t('title')} actions={!data?.legacy && <div className="ov-sk-download">
      {registryPicker}
      {data && <button type="button" aria-expanded={expanded} onClick={() => expand(!expanded)}>{t('customize')}{Object.keys(data.settings.overrides).length > 0 && ' · ' + Object.keys(data.settings.overrides).length}</button>}
      <button type="button" disabled={busy} onClick={() => submit({ action: 'list' })}>{t('refresh')}</button>
    </div>}>
      {(['overview', 'official', 'add'] as const).map(key => <button key={key} type="button" className="vk-dir-row"
        aria-current={tab === key ? 'page' : undefined}
        disabled={busy || (key === 'official' && data?.legacy) || (key === 'add' && disabled)}
        onClick={() => { setTab(key); resetFilters(); setError('') }}>{t(key)}</button>)}
    </SettingsTabs>
    {data && !data.legacy && expanded && <Sources t={t} settings={data.settings} resolved={data.resolved} speeds={speeds}
      disabled={disabled} save={save} measure={() => void submit({ action:'measure' })} />}
    {error && <p role="alert">{t('failed')} {error}</p>}
    {data?.legacy ? <p role="alert">{t('legacy')} <code>{data.standalone}</code></p> : tab === 'add' ? <form onSubmit={e => {
      e.preventDefault()
      if (isPrompt) {
        if (!disabled && markdown.trim()) void submit({ action: 'installPrompt', markdown })
      } else if (!disabled && source.trim()) void submit({ action: 'install', source: source.trim() })
    }}>
      <select aria-label={t('types')} value={isPrompt ? 'prompt' : 'tool'} disabled={busy} onChange={e => setPrompt(e.target.value === 'prompt')}>
        <option value="tool">{t('toolSkill')}</option><option value="prompt">{t('promptSkill')}</option>
      </select>
      {isPrompt ? <>
        <p>{t('promptHint')}</p>
        <input aria-label="SKILL.md" type="file" accept=".md" disabled={busy} onChange={async e => {
          const file = e.target.files?.[0]
          if (!file) return
          setMarkdown('')
          if (file.size > 65536) return setError('SKILL.md > 64 KiB')
          try { setMarkdown(await file.text()); setError('') } catch { setError(t('failed')) }
        }} />
        <textarea aria-label={t('promptSkill')} placeholder={'---\nname: review\ndescription: Review changes\n---\n…'}
          rows={9} disabled={busy} required value={markdown} onChange={e => setMarkdown(e.target.value)} />
      </> : <><label htmlFor="ov-skill-source"><strong>{t('source')}</strong></label>
      <p>{t('help')}</p>
      <input id="ov-skill-source" type="text" value={source} autoFocus disabled={busy} required autoComplete="off"
        placeholder="npm:@scope/package@1.0.0" onChange={e => setSource(e.target.value)} /></> }
      <p>{t('trust')}</p>
      <button className="ov-sk-primary" type="submit" disabled={disabled || !(isPrompt ? markdown : source).trim()}>{t(pending ? 'installing' : 'install')}</button>
      {pending && <InstallBar progress={pending.progress} t={t} />}
    </form> : <>
      <div className="ov-sk-search">
        <input type="search" aria-label={t('search')} placeholder={t('search')} disabled={!!pending} value={query} onChange={e => search(e.target.value)} />
        <div className="ov-sk-filters">
          {states.map(key => <button type="button" key={key} data-filter={key} disabled={!!pending} onClick={() => filter(key)}
            aria-pressed={key === status}>{t(key)} <small>{filtered.filter(row => hasStatus(row, key)).length}</small></button>)}
        </div>
        {tab === 'overview' && <select aria-label={t('types')} value={type} onChange={e => setType(e.target.value)}>
          {(['types', 'toolSkill', 'promptSkill'] as const).map(key => <option key={key} value={key}>{t(key)}</option>)}
        </select>}
        {tab === 'overview' && <select aria-label={t('origins')} disabled={!!pending} value={origin} onChange={e => setOrigin(e.target.value as Origin)}>
          <option value="origins">{t('origins')}</option>
          <option value="official">{t('official')}</option>
          <option value="npm">npm</option>
          {(['plugin', 'system', 'user'] as const).map(key => <option key={key} value={key}>{t(key)}</option>)}
          <option value="local">{t('local')}</option>
        </select>}
      </div>
      {visible.length ? <div className="ov-sk-list">
        {visible.map(row => <Entry key={row.id} {...{ row, t, submit, disabled }} progress={pending?.id === row.id ? pending.progress : undefined} />)}
      </div> : <div className="ov-sk-empty">{busy ? t('working') : t('noMatch')}</div>}
      {visible.some(row => !row.skill) && <p>{t('trust')}</p>}
    </>}
  </section>
}
