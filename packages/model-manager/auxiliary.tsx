import { MenuGroup, MenuSurface, observeStickyMenuGroups } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SettingsNamespaceView, SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { useEffect, useId, useRef, useState } from 'react'
import { modelKey } from '../core/catalog.ts'
import type { Directory, NativeModel } from '../harness/directory.ts'
import { fields, type ModelRemote } from '../harness/providers.ts'
import type { Translate } from './locales.ts'
import { ModelLabel } from './model-label.tsx'
import { Modality } from './modality.tsx'

interface Props {
  t: Translate
  remote: ModelRemote
  directory: Directory
  groups: Directory['groups']
  inputs?: ReadonlyMap<string, readonly string[]> | undefined
  ns: SettingsNamespaceView
  disabled: boolean
  write(operation: () => Promise<unknown>): Promise<void>
}

type Choice = { group: Directory['groups'][number]; model: NativeModel }

export function Auxiliary({ t, remote, directory, groups, inputs, ns, disabled, write }: Props) {
  const values = fields(ns.value) ? ns.value : {}
  const saved = fields(values.model) ? values.model : undefined
  const reasoning = typeof values.reasoningEffort === 'string' ? values.reasoningEffort : ''
  const route = saved ?? (directory.auxiliaryAutomatic === 'primary' ? directory.default : directory.auxiliaryAutomatic)
  const group = groups.find(g => g.id === route?.provider)
  const model = group?.models.find(m => m.id === route?.model)
  const effort = model?.reasoning?.efforts ?? []
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const trigger = useRef<HTMLButtonElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId() + '-models'
  const needle = query.trim().toLowerCase()
  const options: (Choice | null)[] = []
  if (!needle || t('autoAux').toLowerCase().includes(needle)) options.push(null)
  const sections = open && groups.map(provider => {
    const items = provider.models.filter(m => [provider.name, provider.id, m.name, m.id]
      .some(label => label.toLowerCase().includes(needle)))
    const start = options.length
    for (const item of items) options.push({ group: provider, model: item })
    return { provider, items, start }
  })
  const active = Math.min(index, options.length - 1)
  const activeId = active < 0 ? undefined : id + '-' + active
  useEffect(() => {
    if (!open || !list.current) return
    return observeStickyMenuGroups(list.current)
  }, [open, groups, needle])
  useEffect(() => {
    if (open && activeId) document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
  }, [open, activeId, needle])
  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open])

  function update(ops: SettingsPathOpView[]) {
    void write(async () => {
      const result = await remote.settings.mutate(ns.ns, ops, ns.revision)
      if (!result.ok) throw new Error(result.error.message)
    })
  }
  const reset: SettingsPathOpView = { op: 'unset', path: ['reasoningEffort'] }
  function close() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  function selected(choice: Choice | null) {
    return choice ? choice.group.id === saved?.provider && choice.model.id === saved.model : !saved
  }
  function choose(position: number) {
    const choice = options[position]
    if (disabled || choice === undefined) return
    close()
    if (selected(choice)) return
    const value = choice ? { provider: choice.group.id, model: choice.model.id } : 'automatic'
    update([{ op: 'set', path: ['model'], value }, reset])
  }
  function option(position: number) {
    const choice = options[position]
    if (choice === undefined) return null
    const image = choice && (inputs?.get(modelKey(choice.group, choice.model)) ?? choice.model.inputModalities)?.includes('image')
    return <button key={choice?.model.id ?? 'automatic'} id={id + '-' + position} type="button"
      tabIndex={-1} role="menuitemradio" aria-checked={selected(choice)} disabled={disabled}
      className="ov-picker-row" data-highlighted={position === active || undefined}
      onMouseDown={e => e.preventDefault()} onPointerMove={() => setIndex(position)} onClick={() => choose(position)}>
      {choice ? <ModelLabel placement="option" provider={choice.group} model={choice.model} translate={t}
        hint={image && <Modality icon="image" label={t('imageIn')} />} /> : <span>{t('autoAux')}</span>}
      <span aria-hidden="true">{selected(choice) && '✓'}</span>
    </button>
  }
  return <article className="ov-aux">
    <p>{t('auxHint')}</p>
    <div className="ov-aux-controls">
      <div className="ov-aux-chooser" ref={root}>
        <button ref={trigger} type="button" className="ov-aux-trigger" disabled={disabled}
          aria-label={t('auxiliary')} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
          onClick={() => {
            if (open) return close()
            setQuery('')
            const current = groups.flatMap(group => group.models.map(model => ({ group, model }))).findIndex(selected)
            setIndex(current + 1)
            setOpen(true)
          }}>
          {!saved ? <span>{t('autoAux')}</span> : group && model
            ? <ModelLabel placement="menu" provider={group} model={model} translate={t} />
            : <span>{t('inactive')} · {String(saved.provider)} / {String(saved.model)}</span>}
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16">
            <path fill="none" stroke="currentColor" strokeWidth="1.5" d="M3 6l5 5 5-5" />
          </svg>
        </button>
        {open && <MenuSurface data-model-menu="" className="ov-aux-menu">
          <div>
            <input type="search" role="searchbox" autoFocus value={query}
              placeholder={t('pickerSearch')} aria-label={t('pickerSearch')} aria-controls={id}
              aria-activedescendant={activeId} onChange={e => { setQuery(e.target.value); setIndex(0) }}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Escape') close()
                else if (event.key === 'Enter') choose(active)
                else if (options.length && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
                  setIndex((active + (event.key === 'ArrowUp' ? -1 : 1) + options.length) % options.length)
                } else return
                event.preventDefault()
                event.stopPropagation()
              }} />
          </div>
          <div id={id} ref={list} role="menu" aria-label={t('auxiliary')}>
            {options[0] === null && option(0)}
            {sections && sections.map(({ provider, items, start }) => items.length > 0 &&
              <MenuGroup key={provider.id} label={provider.name}>
                {items.map((_, offset) => option(start + offset))}
              </MenuGroup>)}
            {!options.length && <p role="status">{t('noResults')}</p>}
          </div>
        </MenuSurface>}
      </div>
      <select value={reasoning} disabled={disabled || (!!saved && !model) || (!reasoning && !effort.length)} aria-label={t('effort')}
        onChange={e => update([e.target.value ? { op: 'set', path: ['reasoningEffort'], value: e.target.value } : reset])}>
        <option value="">{t('automatic')}</option>
        {reasoning && !effort.some(e => e.id === reasoning) && <option disabled value={reasoning}>{reasoning}</option>}
        {effort.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
      </select>
    </div>
  </article>
}
