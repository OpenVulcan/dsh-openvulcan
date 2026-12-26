import { useEffect, useState, useSyncExternalStore, type ComponentType } from 'react'
import type { AccountDirectory } from '../accounts/contracts.ts'
import type { Directory } from '../harness/directory.ts'
import { ProviderIcon } from './icon.tsx'
import { accounts } from './accounts.tsx'
import type { Translate } from './locales.ts'

const key = 'openvulcan-accounts'
type Selection = Directory['default']
interface ModelDirectory {
  store: {
    subscribe(listener: () => void): () => void
    getSnapshot(): { current: Selection | null; groups: Directory['groups']; pending: Selection | null }
  }
  select(input: Selection): Promise<{ ok: boolean }>
}
interface Props { modelDirectory: ModelDirectory; translate: Translate }
interface Controls {
  locked: boolean
  dismiss(): void
  reportFailure(message: string): void
}
interface Options extends Controls { openPane(pane: { key: string; title: string }): void }
interface Scope {
  modelDirectories: { directoryFor(session: string): ModelDirectory }
  slots: {
    inject(name: string, register: () => () => void): void
    register<T>(slot: { name: string; key?: string; id?: string; order?: number; inject(session: string): Props },
      component: ComponentType<Props & T>): () => void
  }
}

function useChoices(directory: ModelDirectory, t: Translate) {
  const { store } = directory
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [info, setInfo] = useState<AccountDirectory | null>()
  useEffect(() => {
    let active = true
    void accounts().then(data => { if (active) setInfo(data) }, () => { if (active) setInfo(null) })
    return () => { active = false }
  }, [directory])
  const selected = info?.accounts.find(row => row.id === state.current?.provider)
  const base = selected?.provider ?? state.current?.provider
  const extra = info?.accounts.filter(row => row.provider === base) ?? []
  const choices = base && extra.length ? [
    { id: base, label: t('originalAccount'), blocked: false, ready: true }, ...extra,
  ] : []
  return { ...state, info, choices, caption: selected?.label ?? t('originalAccount') }
}

const rowStyle = { display: 'flex', width: '100%', alignItems: 'center', justifyContent: 'space-between',
  padding: '7px 10px', gap: 12, borderRadius: 8, overflowWrap: 'anywhere' } as const

function AccountOption({ modelDirectory, translate: t, locked, openPane }: Props & Options) {
  const { choices, caption, info, current } = useChoices(modelDirectory, t)
  if (!choices.length) return null
  const base = info?.accounts.find(a => a.id === current?.provider)?.provider ?? current?.provider
  const source = info?.sources.find(s => s.id === base)
  return <button type="button" role="menuitem" style={rowStyle} data-model-menu-pane={key} disabled={locked}
    onClick={() => openPane({ key, title: t('accountChoice') })}>
    {source && <ProviderIcon id={source.id} name={source.name} size={18} />}
    <span style={{ marginRight: 'auto' }}>{t('accountChoice')}</span><span>{caption} ›</span>
  </button>
}

function AccountPane({ modelDirectory, translate: t, locked, reportFailure, dismiss }: Props & Controls) {
  const { current, groups, choices, info } = useChoices(modelDirectory, t)
  if (!info || !current || !choices.length) return <p>{t(info === undefined ? 'loading' : 'accountUnavailable')}</p>
  return <>{choices.map(row => {
    const selected = row.id === current.provider
    const model = groups.find(g => g.id === row.id)?.models.find(m => m.id === current.model)
    const effort = current.reasoningEffort
    const enabled = !row.blocked && row.ready && model && (!effort || model.reasoning?.efforts.some(e => e.id === effort))
    return <button key={row.id} type="button" role="menuitemradio" style={rowStyle}
      aria-checked={selected} disabled={locked || !enabled} autoFocus={selected}
      onClick={async () => {
        const snapshot = modelDirectory.store.getSnapshot()
        if (snapshot.current !== current || snapshot.pending) return
        if (selected) return dismiss()
        try {
          const result = await modelDirectory.select({ ...current, provider: row.id })
          if (result.ok) return dismiss()
        } catch { /* Report through the host's persistent toast. */ }
        reportFailure(t('accountSwitchFailed'))
      }}>
      <span>{row.label}</span>{!enabled ? <small>{t('accountUnavailable')}</small> : selected && <span>✓</span>}
    </button>
  })}</>
}

export function installPicker(scope: Scope, translate: Translate) {
  const inject = (session: string) => ({ modelDirectory: scope.modelDirectories.directoryFor(session), translate })
  const options = 'conversation.input.model.options'
  const pane = 'conversation.input.model.pane'
  scope.slots.inject(options, () => scope.slots.register<Options>({ name: options, id: key, order: 10, inject }, AccountOption))
  scope.slots.inject(pane, () => scope.slots.register<Controls>({ name: pane, key, inject }, AccountPane))
}
