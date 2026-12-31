import { useEffect, useState, type DragEvent, type ReactNode } from 'react'
import { IconDragDotsFillRegular, IconRefreshOutlineRegular, useRowDragPreview } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { LibraryRow } from '../harness/directory.ts'
import type { Brand, Service } from './brands.ts'
import { ProviderIcon } from './icon.tsx'
import { Modalities } from './modality.tsx'
import type { Translate } from './locales.ts'

export function SearchIcon() {
  return <svg width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
    <circle cx="8.5" cy="8.5" r="5.8" /><path d="m13 13 4.5 4.5" />
  </svg>
}

export const enabled = (row: LibraryRow) => !row.serviceHidden && row.available && row.visible && row.accountEnabled !== false

export function ActiveModels({ t, count }: { t: Translate; count: number }) {
  return <><i className="vk-ms-dot" data-state={count ? 'ok' : 'off'} />{count} {t(count === 1 ? 'oneActive' : 'activeCount')}</>
}

const previewTokens = ['--vk-panel', '--vk-ink-2', '--vk-fs-2xs', '--dsw-alias-settings-card-fill'] as const

function dropAfter(event: DragEvent<HTMLButtonElement>, horizontal: boolean) {
  const box = event.currentTarget.getBoundingClientRect()
  return horizontal ? event.clientX >= box.left + box.width / 2 : event.clientY >= box.top + box.height / 2
}

export function ProviderRail({ t, brands, active, choose, query, search, add, disabled, revision, reorder, resetOrder }: {
  t: Translate; brands: Brand[]; active?: Brand; query: string; disabled: boolean
  choose(id: string): void; search(value: string): void; add(): void
  revision: number; resetOrder?(): void; reorder(from: string, to: string, after: boolean): void
}) {
  const preview = useRowDragPreview('ov-provider-preview', previewTokens)
  const draggable = !disabled && brands.length > 1
  const [drag, setDrag] = useState<{ id: string; horizontal: boolean }>()
  const [target, setTarget] = useState<{ id: string; after: boolean }>()
  function endDrag() {
    preview.clear()
    setDrag(undefined)
    setTarget(undefined)
  }
  // A profile update invalidates the drag, even if all row IDs still exist.
  // 设置版本变化后放弃旧拖动，避免覆盖其他窗口的排序。
  useEffect(() => { endDrag() }, [revision, query, draggable])
  return <aside className="vk-ms-rail">
    <div className="ov-search">
      <label className="vk-ms-rail-search">
        <SearchIcon />
        <input type="search" value={query} placeholder={t('providerSearch')} aria-label={t('providerSearch')}
          onChange={event => search(event.target.value)} />
      </label>
    </div>
    <div className="vk-ms-rail-sections">
      <div className="vk-ms-rail-heading">
        <span>{t('configuredCount')} · {brands.length}</span>
        <small>
          {draggable && t('dragOrder')}
          {resetOrder && <button type="button" className="ov-reset-order" disabled={disabled}
            title={t('resetOrder')} aria-label={t('resetOrder')} onClick={resetOrder}><IconRefreshOutlineRegular /></button>}
        </small>
      </div>
      <nav aria-label={t('switchTo')}>
        {brands.map((b, index) => {
          const routes = b.services.flatMap(service => service.routes)
          const models = routes.flatMap(route => route.group.models)
          const count = new Set(models.filter(enabled).map(row => row.id)).size
          const edge = target?.id === b.id && drag?.id !== b.id
            ? drag?.horizontal ? target.after ? 'right' : 'left' : target.after ? 'bottom' : 'top'
            : undefined
          return <button key={b.id} type="button" data-brand={b.id}
            className={'vk-ms-rail-row' + (b.id === active?.id ? ' active' : '')}
            aria-pressed={b.id === active?.id} onClick={() => choose(b.id)}
            data-dragging={drag?.id === b.id || undefined} data-drop-target={edge}
            aria-keyshortcuts={draggable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
            onKeyDown={event => {
              if (!draggable || !event.altKey || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return
              event.preventDefault()
              const down = event.key === 'ArrowDown'
              const neighbor = brands[index + (down ? 1 : -1)]
              if (neighbor) reorder(b.id, neighbor.id, down)
            }}
            onDragOver={event => {
              if (!drag || !draggable) return
              event.preventDefault()
              event.dataTransfer.dropEffect = 'move'
              const after = dropAfter(event, drag.horizontal)
              if (target?.id !== b.id || target.after !== after) setTarget({ id: b.id, after })
            }}
            onDragLeave={event => {
              if (target?.id === b.id && !event.currentTarget.contains(event.relatedTarget as Node | null)) setTarget(undefined)
            }}
            onDrop={event => {
              if (!drag || !draggable) return
              event.preventDefault()
              endDrag()
              reorder(drag.id, b.id, dropAfter(event, drag.horizontal))
            }}>
            <ProviderIcon id={b.id} name={b.name} size={32} />
            <span className="vk-ms-rail-name">{b.name}</span>
            <span className="vk-ms-rail-meta">
              <span><i className="vk-ms-dot" data-state={count ? 'ok' : 'off'} />{routes.length} {t(routes.length === 1 ? 'oneAccount' : 'accountCount')}</span>
              {b.services.length > 1 ? <span>{b.services.length} {t('serviceCount')}</span>
                : <span>{count} {t(count === 1 ? 'oneActive' : 'activeCount')}</span>}
            </span>
            <span className="ov-provider-grip" aria-hidden="true" draggable={draggable}
              onClick={event => event.stopPropagation()}
              onDragStart={event => {
                if (!draggable) { event.preventDefault(); return }
                const row = event.currentTarget.parentElement!
                event.dataTransfer.effectAllowed = 'move'
                event.dataTransfer.setData('application/x-openvulcan-provider-order', b.id)
                setDrag({ id: b.id, horizontal: getComputedStyle(row.parentElement!).display === 'flex' })
                preview.start(event, row)
              }}
              onDragEnd={endDrag}>
              <IconDragDotsFillRegular />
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
  const owners = new Map(routes.flatMap(route => route.group.models.filter(model => !model.serviceHidden)
    .map(model => [model, route] as const)))
  return <div className="ov-picker-view">
    <ModelTable t={t} batch={batch} scopeKey={JSON.stringify([current?.service.id, ownerId])}
      models={[...owners.keys()]} picker={row => owners.get(row)!.name}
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
        const owner = owners.get(row)!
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

export interface Batch {
  actions?(keys: string[]): ReactNode
  locked: boolean
  apply(keys: string[], value: boolean, done?: () => void): void
}

// Keep selection local to the displayed keys. A scope change must never carry
// hidden choices over to another provider, filter or capability.
// 仅操作当前可见的模型。账号、筛选或用途变化时不保留隐藏的勾选。
export function useModelSelection(t: Translate, scopeId: string, eligible: { key: string; visible: boolean }[],
  batch: Batch, label: string) {
  const [selection, setSelection] = useState(() => ({ scopeId, keys: new Set<string>() }))
  const keys = selection.scopeId === scopeId ? selection.keys : new Set<string>()
  if (selection.scopeId !== scopeId) setSelection({ scopeId, keys })
  const picked = eligible.filter(row => keys.has(row.key))
  const clear = () => setSelection({ scopeId, keys: new Set() })
  const allKeys = eligible.map(row => row.key)
  function checkbox(ids: string[], name: string) {
    const count = ids.filter(id => keys.has(id)).length
    const all = count > 0 && count === ids.length
    return <span className="vk-ms-select-cell">
      <input className="vk-check" type="checkbox" aria-label={name}
        ref={node => { if (node) node.indeterminate = count > 0 && !all }}
        checked={all} disabled={batch.locked || !ids.length} onChange={() => {
          const next = new Set(keys)
          for (const id of ids) {
            if (all) next.delete(id)
            else next.add(id)
          }
          setSelection({ scopeId, keys: next })
        }} />
    </span>
  }
  const change = (value: boolean) => <button type="button"
    disabled={batch.locked || picked.every(row => row.visible === value)}
    onClick={() => batch.apply(picked.map(row => row.key), value, clear)}>{t(value ? 'enableSelected' : 'disableSelected')}</button>
  const toolbar = picked.length ? <div className="vk-ms-bulk-bar" role="toolbar" aria-label={label}>
    <strong>{t('selectionCount').replace('{count}', String(picked.length))}</strong>
    <button type="button" disabled={batch.locked || picked.length === eligible.length}
      onClick={() => setSelection({ scopeId, keys: new Set(allKeys) })}>{t('selectFiltered')} ({eligible.length})</button>
    <span className="vk-ms-bulk-group"><span>{label}</span>{change(true)}{change(false)}</span>
    {batch.actions?.(picked.map(row => row.key))}
    <button type="button" disabled={batch.locked} onClick={clear}>{t('clearSelection')}</button>
  </div> : null
  return { keys, checkbox, selectAll: checkbox(allKeys, t('selectFiltered')), toolbar }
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
  const selection = useModelSelection(t, scopeId, rows.filter(row => row.accountEnabled !== false), batch, t('modelConversation'))
  if (!picker && scope && !models.length) return <>{scope}</>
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
      {selection.toolbar ?? <small className="vk-mcat-filter-summary vk-ms-catalog-status">{t('modelCount')} · {rows.length} / {models.length}</small>}
    </div>
    <div className="ov-catalog-rows vk-mcat-catalog">
      <div className="ov-catalog-labels vk-mcat-catalog-heading">
        {selection.selectAll}
        <span>{t('modelName')}</span><span>{t('modelState')}</span><span>{t('modelConversation')}</span>
      </div>
      {rows.map(row => {
        const ids = row.accountEnabled === false ? [] : [row.key]
        const name = t('selectModel') + ' · ' + row.name + ' · ' + (picker?.(row) ?? row.id)
        return children(row, selection.checkbox(ids, name), ids.length > 0 && selection.keys.has(row.key))
      })}
      {!rows.length && <p className="ov-missing">{t('noResults')} <button type="button"
        onClick={() => { setSearch(''); setFilter('all') }}>{t('reset')}</button></p>}
    </div>
  </section>
}
