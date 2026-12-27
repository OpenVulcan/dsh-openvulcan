import { useState, type ReactNode } from 'react'
import type { LibraryRow } from '../harness/directory.ts'
import type { Brand, Service } from './brands.ts'
import { ProviderIcon } from './icon.tsx'
import type { Translate } from './locales.ts'

export function SearchIcon() {
  return <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <circle cx="8.5" cy="8.5" r="5.8" /><path d="m13 13 4.5 4.5" />
  </svg>
}

export const enabled = (row: LibraryRow) => row.available && row.visible && row.accountEnabled !== false

export function ActiveModels({ t, count }: { t: Translate; count: number }) {
  return <><i className="vk-ms-dot" data-state={count ? 'ok' : 'off'} />{count} {t(count === 1 ? 'oneActive' : 'activeCount')}</>
}

export function ProviderRail({ t, brands, active, choose, query, search, add, disabled }: {
  t: Translate; brands: Brand[]; active?: Brand; query: string; disabled: boolean
  choose(id: string): void; search(value: string): void; add(): void
}) {
  return <aside className="vk-ms-rail">
    <div className="ov-search">
      <label className="vk-ms-rail-search">
        <SearchIcon />
        <input type="search" value={query} placeholder={t('providerSearch')} aria-label={t('providerSearch')}
          onChange={event => search(event.target.value)} />
      </label>
    </div>
    <div className="vk-ms-rail-sections">
      <div className="vk-ms-rail-heading">{t('configuredCount')} · {brands.length}</div>
      <nav aria-label={t('switchTo')}>
        {brands.map(b => {
          const routes = b.services.flatMap(service => service.routes)
          const models = routes.flatMap(route => route.group.models)
          const count = new Set(models.filter(enabled).map(row => row.id)).size
          return <button key={b.id} type="button" data-brand={b.id}
            className={'vk-ms-rail-row' + (b.id === active?.id ? ' active' : '')}
            aria-pressed={b.id === active?.id} onClick={() => choose(b.id)}>
            <ProviderIcon id={b.id} name={b.name} size={26} />
            <span className="vk-ms-rail-name">{b.name}</span>
            <span className="vk-ms-rail-meta">
              <span><i className="vk-ms-dot" data-state={count ? 'ok' : 'off'} />{routes.length} {t(routes.length === 1 ? 'oneAccount' : 'accountCount')}</span>
              {b.services.length > 1 ? <span>{b.services.length} {t('serviceCount')}</span>
                : <span>{count} {t(count === 1 ? 'oneActive' : 'activeCount')}</span>}
            </span>
            {models.some(row => row.isDefault) && <span className="ov-dot" title={t('defaultLabel')} />}
          </button>
        })}
      </nav>
    </div>
    <div className="vk-ms-rail-foot">
      <button type="button" className="ov-add" disabled={disabled} onClick={add}>
        <span aria-hidden="true">＋</span>{t('addService')}
      </button>
    </div>
  </aside>
}

export function PickerView({ t, brands, caption, choose, toggle, batch }: {
  batch: Batch
  t: Translate; brands: Brand[]; caption(service: Service): string
  choose(brand: string, service: string, account: string): void; toggle(row: LibraryRow): ReactNode
}) {
  const [entry, setEntry] = useState('')
  const [account, setAccount] = useState('')
  const services = brands.flatMap(brand => brand.services.map(service => {
    const label = caption(service)
    const title = label.startsWith(brand.name) ? label : brand.name + ' · ' + label
    return { brand, service, title }
  }))
  const current = services.find(item => item.service.id === entry)
  const ownerId = current?.service.routes.find(r => r.group.id === account)?.group.id
  const routes = (current ? [current] : services).flatMap(({ brand, service, title }) =>
    service.routes.filter(r => !ownerId || r.group.id === ownerId).map(({ group, label }) => ({
      brand, service, group, name: title + ' · ' + (label ?? t('originalAccount')),
    })))
  const owners = new Map(routes.flatMap(route => route.group.models.map(model => [model.key, route] as const)))
  return <div className="ov-picker-view">
    <ModelTable t={t} batch={batch} scopeKey={JSON.stringify([current?.service.id, ownerId])}
      models={routes.flatMap(r => r.group.models)} picker={row => owners.get(row.key)!.name}
      filters={<>
        <select aria-label={t('brandScope')} value={current?.service.id ?? ''}
          onChange={e => { setEntry(e.target.value); setAccount('') }}>
          <option value="">{t('allServices')}</option>
          {services.map(({ service, title }) => <option key={service.id} value={service.id}>{title}</option>)}
        </select>
        {current && <select aria-label={t('accountScope')} value={ownerId ?? ''} onChange={e => setAccount(e.target.value)}>
          <option value="">{t('allAccounts')}</option>
          {current.service.routes.map(r => <option key={r.group.id} value={r.group.id}>
            {r.label ?? t('originalAccount')}</option>)}
        </select>}
      </>}>
      {(row, checkbox, picked) => {
        const owner = owners.get(row.key)!
        return <div className="ov-item" key={row.key}>
          <div className="ov-row vk-mcat-catalog-row" data-selected={picked || undefined}>
            {checkbox}
            <button className="ov-route" type="button" title={t('openModels')}
              onClick={() => choose(owner.brand.id, owner.service.id, owner.group.id)}>
              <ProviderIcon id={owner.brand.id} name={owner.brand.name} />
              <span><strong>{row.name}</strong>
                {row.isDefault && <span className="ov-default">{t('defaultLabel')}</span>}
                <small>{owner.name} · {row.id}</small>
              </span>
              <Modalities row={row} t={t} />
            </button>
            <small className="ov-model-state" data-enabled={enabled(row)}>
              {t(row.accountEnabled === false ? 'accountOff' : !row.visible ? 'hidden' : row.available ? 'filterActive' : 'inactive')}
            </small>
            {toggle(row)}
          </div>
        </div>
      }}
    </ModelTable>
  </div>
}

const icons = {
  down: 'M12 3v18m-6-6 6 6 6-6',
  up: 'M12 21V3m-6 6 6-6 6 6',
  text: 'M5 7V4h14v3m-7-3v16m-4 0h8',
  image: 'M3 3h18v18H3ZM3 17l5-5 4 4 4-5 5 5M10 8a1.5 1.5 0 1 1-3 0a1.5 1.5 0 1 1 3 0',
}

export function Modality({ icon, label }: { icon: keyof typeof icons; label?: string }) {
  return <span className={'vk-mcat-modality-icon' + (label ? '' : ' muted')} title={label}
    aria-hidden={!label || undefined} role={label ? 'img' : undefined} aria-label={label}>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true"><path d={icons[icon]} /></svg>
  </span>
}

export function Modalities({ row, t }: { row: LibraryRow; t: Translate }) {
  const inputs = row.inputModalities
  if (!inputs?.length) return null
  return <span className="vk-mcat-modality-summary">
    <span className="vk-mcat-modality-group">
      <Modality icon="down" />
      {inputs.includes('text') && <Modality icon="text" label={t('textIn')} />}
      {inputs.includes('image') && <Modality icon="image" label={t('imageIn')} />}
    </span>
    <span className="vk-mcat-modality-group">
      <Modality icon="up" /><Modality icon="text" label={t('textOut')} />
    </span>
  </span>
}

export interface Batch {
  locked: boolean
  apply(keys: string[], value: boolean, done: () => void): void
}

export function ModelTable({ t, models, picker, scope, scopeKey, filters, batch, children }: {
  scope?: ReactNode
  scopeKey: string
  batch: Batch
  filters?: ReactNode
  picker?(row: LibraryRow): string
  t: Translate; models: LibraryRow[]; children(row: LibraryRow, checkbox: ReactNode, picked: boolean): ReactNode
}) {
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState(picker ? 'active' : 'all')
  const needle = search.trim().toLowerCase()
  const rows = models.filter(row => (filter === 'all' || (filter === 'image' ? row.inputModalities?.includes('image')
    : enabled(row) === (filter === 'active'))) &&
    (!needle || [row.id, row.name, picker?.(row) ?? ''].some(value => value.toLowerCase().includes(needle))))
  const scopeId = JSON.stringify([scopeKey, filter, needle])
  const [selection, setSelection] = useState(() => ({ scopeId, keys: new Set<string>() }))
  function select(keys: Set<string>) { setSelection({ scopeId, keys }) }
  if (selection.scopeId !== scopeId) select(new Set())
  const eligible = rows.filter(row => row.accountEnabled !== false)
  const picked = eligible.filter(row => selection.keys.has(row.key))
  const all = !!picked.length && picked.length === eligible.length
  const selectAll = () => select(new Set(eligible.map(row => row.key)))
  const clear = () => select(new Set())
  const change = (value: boolean) => <button type="button"
    disabled={batch.locked || picked.every(row => row.visible === value)}
    onClick={() => batch.apply(picked.map(row => row.key), value, clear)}>{t(value ? 'enableSelected' : 'disableSelected')}</button>
  return <section className="vk-ms-section vk-ms-models">
    <h3 className="vk-ms-section-title">{t(picker ? 'picker' : 'modelName')} <small>{picker ? models.filter(enabled).length : models.length}</small></h3>
    {scope}
    <div className="ov-catalog-filters">
      <label className="vk-mcat-search"><SearchIcon /><input type="search" aria-label={t(picker ? 'pickerSearch' : 'search')} placeholder={t(picker ? 'pickerSearch' : 'search')}
        value={search} onChange={event => setSearch(event.target.value)} /></label>
      {filters}
      <select aria-label={t('filterState')} value={filter} onChange={event => setFilter(event.target.value)}>
        <option value="all">{t('filterAll')}</option>
        <option value="active">{t('filterActive')}</option>
        <option value="other">{t('filterOther')}</option>
        <option value="image">{t('imageIn')}</option>
      </select>
      {picked.length ? <div className="vk-ms-bulk-bar" role="toolbar" aria-label={t('modelConversation')}>
        <strong>{t('selectionCount').replace('{count}', String(picked.length))}</strong>
        <button type="button" disabled={batch.locked || all} onClick={selectAll}>{t('selectFiltered')} ({eligible.length})</button>
        <span className="vk-ms-bulk-group"><span>{t('modelConversation')}</span>{change(true)}{change(false)}</span>
        <button type="button" disabled={batch.locked} onClick={clear}>{t('clearSelection')}</button>
      </div> : <small className="vk-mcat-filter-summary vk-ms-catalog-status">{t('modelCount')} · {rows.length} / {models.length}</small>}
    </div>
    <div className="ov-catalog-rows vk-mcat-catalog">
      <div className="ov-catalog-labels vk-mcat-catalog-heading">
        <span className="vk-ms-select-cell"><input className="vk-check" type="checkbox" aria-label={t('selectFiltered')}
          ref={node => { if (node) node.indeterminate = !!picked.length && !all }}
          checked={all} disabled={batch.locked || !eligible.length} onChange={all ? clear : selectAll} /></span>
        <span>{t('modelName')}</span><span>{t('modelState')}</span><span>{t('modelConversation')}</span>
      </div>
      {rows.map(row => {
        const checked = row.accountEnabled !== false && selection.keys.has(row.key)
        return children(row, <span className="vk-ms-select-cell">
          <input className="vk-check" type="checkbox" aria-label={t('selectModel') + ' · ' + row.name + ' · ' + (picker?.(row) ?? row.id)}
            checked={checked} disabled={batch.locked || row.accountEnabled === false} onChange={event => {
              const next = new Set(selection.keys)
              if (event.target.checked) next.add(row.key)
              else next.delete(row.key)
              select(next)
            }} />
        </span>, checked)
      })}
      {!rows.length && <p className="ov-missing">{t('noResults')} <button type="button"
        onClick={() => { setSearch(''); setFilter('all') }}>{t('reset')}</button></p>}
    </div>
  </section>
}
