import { useEffect, useState, useSyncExternalStore, type ComponentType } from 'react'
import { goSupplementId, accountPrefix, codexId, type AccountDirectory } from '../accounts/contracts.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import type { Directory } from '../harness/directory.ts'
import { ProviderIcon } from './icon.tsx'
import { accounts } from './accounts.tsx'
import type { Translate } from './locales.ts'
import { UsageBar } from './usage.tsx'
import type { ModelWorkspace } from './navigation.ts'
import { brand } from './brands.ts'
import dockStyles from './dock.css'

const key = 'openvulcan-accounts'
type Selection = Directory['default']
interface ModelDirectory {
  store: {
    subscribe(listener: () => void): () => void
    getSnapshot(): { current: Selection | null; groups: Directory['groups']; pending: Selection | null }
  }
  select(input: Selection): Promise<{ ok: boolean }>
}
interface Props { modelDirectory: ModelDirectory; translate: Translate; workspace: ModelWorkspace }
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

function useChoices(directory: ModelDirectory, t: Translate, revision = 0) {
  const { store } = directory
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const [info, setInfo] = useState<AccountDirectory | null>()
  useEffect(() => {
    let active = true
    void accounts().then(data => { if (active) setInfo(data) }, () => { if (active) setInfo(null) })
    return () => { active = false }
  }, [directory, revision])
  const selected = info?.accounts.find(row => row.id === state.current?.provider)
  const base = selected?.provider ?? (state.current?.provider === goSupplementId ? 'opencode-go' : state.current?.provider)
  const extra = info?.accounts.filter(row => row.provider === base) ?? []
  const source = info?.sources.find(s => s.id === base)
  const original = source?.originalLabel
  const originalId = base === 'opencode-go' && state.groups.find(g => g.id === goSupplementId)
    ?.models.some(m => m.id === state.current?.model) ? goSupplementId : base
  const choices = base && (extra.length || original) ? [
    ...(source?.managed ? [] : [{ id: originalId!, label: original ?? t('originalAccount'), blocked: false, ready: true }]),
    ...extra,
  ] : []
  return { ...state, info, choices, caption: selected?.label ?? original ?? t('originalAccount') }
}

const rowStyle = { display: 'flex', width: '100%', alignItems: 'center', justifyContent: 'space-between',
  padding: '7px 10px', gap: 12, borderRadius: 8, overflowWrap: 'anywhere' } as const

function AccountOption({ modelDirectory, translate: t, workspace, locked, openPane, dismiss }: Props & Options) {
  const { choices, caption, info, current } = useChoices(modelDirectory, t)
  const base = info?.accounts.find(a => a.id === current?.provider)?.provider ?? current?.provider
  const source = info?.sources.find(s => s.id === base)
  return <>{!!choices.length && <button type="button" role="menuitem" style={rowStyle} data-model-menu-pane={key} disabled={locked}
    onClick={() => openPane({ key, title: t('accountChoice') })}>
    {source && <ProviderIcon id={source.id} name={source.name} size={18} />}
    <span style={{ marginRight: 'auto' }}>{t('accountChoice')}</span><span>{caption} ›</span>
  </button>}
    <button type="button" role="menuitem" style={rowStyle} onClick={() => {
      dismiss()
      workspace.open(base, current)
    }}>{t('openModels')}<span aria-hidden="true">↗</span></button>
  </>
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

function UsageDock({ modelDirectory, translate: t, workspace }: Props) {
  const store = workspace.usage
  const revision = useSyncExternalStore(store.subscribe, store.generation)
  const { current, info, groups } = useChoices(modelDirectory, t, revision)
  if (!current || !groups.some(g => g.id === current.provider && g.models.some(m => m.id === current.model))) return null
  const id = current.provider
  const extra = info?.accounts.find(a => a.id === id)
  const service = extra?.provider ?? (id === goSupplementId ? 'opencode-go' : id)
  const source = info?.sources.find(s => s.id === service)
  const name = source?.name ?? groups.find(g => g.id === id)?.name ?? id
  const spec = extra && (!extra.ready || extra.blocked) ? undefined : source?.usage
  if (!extra && id.startsWith(accountPrefix)) return null
  const label = extra?.label ?? source?.originalLabel ??
    (service === planId ? 'ChatGPT' : service === codexId ? 'Codex' : brand(service, name).name)
  return <button type="button" className="ov-dock" data-ov-route={id}
    title={[t('openModels'), name, ...(label === name ? [] : [label]), current.model].join(' · ')}
    onMouseDown={e => e.preventDefault()} onClick={() => workspace.open(service, current)}>
    <style>{dockStyles}</style>
    <ProviderIcon id={service} name={name} size={18} />
    <span className="ov-dock-label">{label}</span>
    {spec && spec.bar !== 'off' && <UsageBar store={store} id={id} spec={spec}
      namespace={source?.usageNamespace} model={current.model} t={t} />}
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true">
      <path d="M4.5 2.5 8 6l-3.5 3.5" /></svg>
  </button>
}

export function installPicker(scope: Scope, translate: Translate, workspace: ModelWorkspace) {
  const inject = (session: string) => ({ modelDirectory: scope.modelDirectories.directoryFor(session), translate, workspace })
  for (const name of ['conversation.composer.dock', 'conversation.hero.options']) {
    scope.slots.inject(name, () => scope.slots.register({ name, id: 'openvulcan-usage', order: -1, inject }, UsageDock))
  }
  const options = 'conversation.input.model.options'
  const pane = 'conversation.input.model.pane'
  scope.slots.inject(options, () => scope.slots.register<Options>({ name: options, id: key, order: 10, inject }, AccountOption))
  scope.slots.inject(pane, () => scope.slots.register<Controls>({ name: pane, key, inject }, AccountPane))
}
