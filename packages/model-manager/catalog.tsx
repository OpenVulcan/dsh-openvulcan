import { goSupplementId, type AccountDirectory } from '../accounts/contracts.ts'
import { ProviderIcon } from './icon.tsx'
import { useEffect, useRef, useState } from 'react'
import type { CatalogInfo, Entry, ModelSpec } from '../model-catalog/runtime.ts'
import { catalogPath, maxImportBytes } from '../model-catalog/routes.ts'
import { addNative, canSupplementNative, type NativeCatalog, type NativeRemote } from '../harness/native.ts'
import type { Group } from '../harness/directory.ts'
import type { Translate } from './locales.ts'

type DirectoryInfo = CatalogInfo & { nativeResponses: string[]; nativeModels: NativeCatalog }

interface Props {
  t: Translate
  remote: NativeRemote
  accounts?: AccountDirectory
  groups: Group[]
  writable: boolean
  enable(key: string): Promise<void>
  reload(): Promise<void>
}

export function ModelCatalog({ t, remote, accounts, groups, writable, enable, reload }: Props) {
  const [info, setInfo] = useState<DirectoryInfo>()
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
      const result = await fetch(catalogPath, {
        method: 'POST', cache: 'no-store', redirect: 'error',
        headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, id, snapshot }),
      })
      if (!result.ok) throw new Error()
      const next: DirectoryInfo = await result.json()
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

  async function add(entry: Entry, model: ModelSpec) {
    setPending(true)
    setError('')
    setNotice('')
    try {
      await addNative(remote, entry, model, info?.nativeResponses, info?.nativeModels)
      await reload()
      setNotice(t('savedNative'))
    } catch (e) { setError(String(e)) }
    finally { setPending(false) }
  }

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
          {installed?.entries.map(entry => {
            const native = entry.binding.kind === 'native'
            const id = entry.binding.providerId
            const group = groups.find(item => item.id === id)
            const aliases = accounts?.accounts.filter(a => a.ready && !a.blocked &&
              (a.provider === id || (id === 'open-design' && a.provider === 'open-design-account'))) ?? []
            const routes = groups.filter(item => item.id === id || (id === 'opencode-go' && item.id === goSupplementId)
              || aliases.some(a => a.id === item.id))
            return <div key={entry.id}>
              <p>{group?.name ?? entry.binding.providerId} · {t(native ? 'native' : 'independent')} · {entry.models.length}</p>
              {native && <p>{t('nativeHint')}</p>}
              {entry.models.map(model => {
                const rows = routes.flatMap(route => route.models.filter(item => item.id === model.id))
                const row = rows.find(r => r.visible && r.available) ?? rows.find(r => r.visible) ?? rows[0]
                return <div key={model.id} className="ov-row">
                  <span><strong>{model.name}</strong><small>{model.id} · {model.contextWindow.toLocaleString()} / {model.maxContextWindow.toLocaleString()}
                    {model.maxOutputTokens && ' · ' + t('output') + ' ' + model.maxOutputTokens.toLocaleString()}</small></span>
                  {row && !row.visible && rows.length === 1 ? <div className="ov-actions">
                    <button type="button" disabled={pending || !writable}
                      onClick={() => void enable(row.key)}>{t('addModel')}</button>
                  </div> : native && canSupplementNative(entry, model, info.nativeModels) ? <div className="ov-actions">
                    <button type="button" disabled={pending || !writable}
                      onClick={() => void add(entry, model)}>{t(row ? 'supplement' : 'addModel')}</button>
                  </div> : <small>{t(row && !row.visible ? 'hidden' : row?.available ? 'enabled' : 'inactive')}</small>}
                </div>
              })}
            </div>
          })}
        </div>}
      </article>
    })}
  </div>
}
