import { ThresholdDock } from './threshold-dock.tsx'
import { useCallback, useSyncExternalStore, type ComponentType } from 'react'
import { goSupplementId, accountPrefix, codexId, type AccountDirectory } from '../accounts/contracts.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import type { Directory } from '../harness/directory.ts'
import { isEnabled, modelKey, section } from '../core/catalog.ts'
import { bindSelector, type PickerAccounts, type PickerCatalog, type Preferences } from './selector.ts'
import { ProviderIcon } from './icon.tsx'
import { accounts } from './accounts.tsx'
import type { Translate } from './locales.ts'
import { UsageButton } from './usage.tsx'
import type { ModelWorkspace } from './navigation.ts'
import { brand } from './brands.ts'
import { ReasoningScale } from './reasoning-scale.tsx'
import { effortScale } from './levels.ts'
import { pickerInputs, PickerModelLabel, type LabelOwner } from './model-label.tsx'
import scaleStyles from './vulcan-picker.css'
import { statStyles } from 'openvulcan:stat-pill'
import dockStyles from './dock.css'
import pickerStyles from './picker.css'

const key = 'openvulcan-accounts'
type Selection = Directory['default']
interface ModelDirectory {
  store: {
    subscribe(listener: () => void): () => void
    getSnapshot(): { current: Selection | null; groups: Directory['groups']; pending: Selection | null }
  }
  select(input: Selection): Promise<{ ok: boolean }>
}
export interface Props {
  session: string
  inputs: ReturnType<typeof pickerInputs>
  modelDirectory: ModelDirectory; translate: Translate; workspace: ModelWorkspace
  directory: PickerAccounts; preferences: Preferences
}
interface Controls {
  locked: boolean
  dismiss(): void
  reportFailure(message: string): void
}
interface Options extends Controls { openPane(pane: { key: string; title: string }): void }
interface Scope {
  effect(setup: () => () => void, label: string): void
  configForms: { get(id: string): Preferences }
  modelDirectories: { catalogState: PickerCatalog; directoryFor(session: string): ModelDirectory }
  slots: {
    inject(name: string, register: () => () => void): void
    register<T>(slot: { name: string; key?: string; id?: string; order?: number; inject(session: string): Props },
      component: ComponentType<Props & T>): () => void
  }
}

// One account snapshot for the menu, original group labels and usage dock.
// 菜单、原有账号分组名和底栏共用一次查询，过期结果不能覆盖新凭据。
function pickerAccounts(usage: ModelWorkspace['usage']) {
  const listeners = new Set<() => void>()
  let data: AccountDirectory | null | undefined
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => data,
    attach() {
      let revision = -1
      const update = () => {
        const current = usage.generation()
        if (revision === current) return
        revision = current
        void accounts().catch(() => null).then(value => {
          if (revision !== current) return
          data = value
          for (const listener of listeners) listener()
        })
      }
      update()
      const off = usage.subscribe(update)
      return () => { revision = -1; off() }
    },
  }
}

function useChoices({ modelDirectory: { store }, translate: t, directory, preferences }: Props) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const info = useSyncExternalStore(directory.subscribe, directory.getSnapshot)
  const flags = useSyncExternalStore(useCallback(fn => preferences.subscribe(fn), [preferences]),
    () => preferences.getSnapshot()).value
  const selected = info?.accounts.find(row => row.id === state.current?.provider)
  const base = selected?.provider ?? (state.current?.provider === goSupplementId ? 'opencode-go' : state.current?.provider)
  const extra = info?.accounts.filter(row => row.provider === base) ?? []
  const source = info?.sources.find(s => s.id === base)
  const original = source?.originalLabel
  const originalId = base === 'opencode-go' && state.groups.find(g => g.id === goSupplementId)
    ?.models.some(m => m.id === state.current?.model) ? goSupplementId : base
  const choices = base && flags?.selectorServices?.[base] !== false
    && flags?.selectorServices?.[base + '/' + state.current?.model] !== false && (extra.length || original) ? [
    ...(source?.managed ? [] : [{ id: originalId!, label: original ?? t('originalAccount'), blocked: false, ready: true }]),
    ...extra,
  ].filter(row => !flags || !state.current || (isEnabled(flags.modelAccounts ?? {}, row.id)
    && isEnabled(flags.models, modelKey(row, { id: state.current.model })))) : []
  return { ...state, info, choices, caption: selected?.label ?? original ?? t('originalAccount') }
}

function AccountOption(props: Props & Options) {
  const { translate: t, workspace, locked, openPane, dismiss } = props
  const { choices, caption, info, current, groups } = useChoices(props)
  const base = info?.accounts.find(a => a.id === current?.provider)?.provider ?? current?.provider
  const model = groups.find(g => g.id === current?.provider)?.models.find(m => m.id === current?.model)
  const scale = current && effortScale(base ?? current.provider, model?.reasoning, current.reasoningEffort, t)
  async function choose(index: number) {
    const snapshot = props.modelDirectory.store.getSnapshot()
    if (locked || !current || snapshot.pending || snapshot.current !== current || !scale || index === scale.selected) return
    const level = scale.levels[index]
    if (!level) return
    try {
      const result = await props.modelDirectory.select({ provider: current.provider, model: current.model,
        ...(index === scale.standard ? {} : { reasoningEffort: level.id }) })
      if (result.ok) return
    } catch { /* The menu owner displays failures even after the original option unmounts. */ }
    props.reportFailure(t('effortFailed'))
  }
  return <>
    {!!choices.length && <button type="button" role="menuitem" className="ov-picker-row" data-model-menu-pane={key}
      disabled={locked} onClick={() => openPane({ key, title: t('accountChoice') })}>
      <span>{t('accountChoice')}</span>
      <span className="ov-picker-value" title={caption}>{caption}</span>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d="m4.5 2.5 3.5 3.5-3.5 3.5" />
      </svg>
    </button>}
    <button type="button" role="menuitem" className="ov-picker-row" onClick={() => {
      dismiss()
      workspace.open(base, current)
    }}>
      <span>{t('openModels')}</span>
      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M3 9 9 3M3.5 3H9v5.5" />
      </svg>
    </button>
    {scale && <ReasoningScale key={JSON.stringify([props.session, current.provider, current.model, scale.levels])}
      t={t} {...scale} locked={locked} choose={choose} />}
  </>
}

function AccountPane(props: Props & Controls) {
  const { modelDirectory, translate: t, locked, reportFailure, dismiss } = props
  const { current, groups, choices, info } = useChoices(props)
  if (!info || !current || !choices.length) return <p className="ov-picker-message">{t(info === undefined ? 'loading' : 'accountUnavailable')}</p>
  return <>{choices.map(row => {
    const selected = row.id === current.provider
    const model = groups.find(g => g.id === row.id)?.models.find(m => m.id === current.model)
    const effort = current.reasoningEffort
    const enabled = !row.blocked && row.ready && model && (!effort || model.reasoning?.efforts.some(e => e.id === effort))
    return <button key={row.id} type="button" role="menuitemradio" className="ov-picker-row" title={row.label}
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
      <span>{row.label}</span>
      {!enabled ? <small>{t('accountUnavailable')}</small> : selected &&
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="m2 7 3.5 3.5L12 4" /></svg>}
    </button>
  })}</>
}

function UsageDock(props: Props) {
  return <><ThresholdDock {...props} /><UsageLabel {...props} /></>
}

function UsageLabel(props: Props) {
  const { translate: t, workspace } = props
  const store = workspace.usage
  const { current, info, groups } = useChoices(props)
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
  return <UsageButton key={JSON.stringify([props.session, id, current.model])} id={id} store={store}
    model={current.model} spec={spec?.bar === 'off' ? undefined : spec} namespace={source?.usageNamespace}
    name={name} label={label} service={service} t={t} />
}

export function installPicker(scope: Scope, translate: Translate, workspace: ModelWorkspace) {
  const preferences = scope.configForms.get(section)
  const directory = pickerAccounts(workspace.usage)
  const inputs = pickerInputs(scope.modelDirectories.catalogState)
  scope.effect(inputs.attach, 'OpenVulcan picker inputs')
  scope.effect(directory.attach, 'OpenVulcan selector accounts')
  scope.effect(() => bindSelector(scope.modelDirectories.catalogState, preferences, directory),
    'OpenVulcan conversation model visibility')
  // The menu lives in a portal and can open without a usage dock or a Vulcan skin.
  // 选模菜单在独立弹层中，未挂载用量条或关闭主题时也需要自己的样式。
  scope.effect(() => {
    const sheet = document.createElement('style')
    sheet.textContent = [statStyles, dockStyles, scaleStyles, pickerStyles].join('\n')
    document.head.appendChild(sheet)
    return () => sheet.remove()
  }, 'OpenVulcan model picker styles')
  const inject = (session: string) => ({
    session, inputs, modelDirectory: scope.modelDirectories.directoryFor(session), translate, workspace, preferences, directory,
  })
  for (const name of ['conversation.composer.dock', 'conversation.hero.options']) {
    scope.slots.inject(name, () => scope.slots.register({ name, id: 'openvulcan-usage', order: -1, inject }, UsageDock))
  }
  const label = 'conversation.input.model.label'
  scope.slots.inject(label, () => scope.slots.register<LabelOwner>({ name: label, inject }, PickerModelLabel))
  const options = 'conversation.input.model.options'
  const pane = 'conversation.input.model.pane'
  scope.slots.inject(options, () => scope.slots.register<Options>({ name: options, id: key, order: 10, inject }, AccountOption))
  scope.slots.inject(pane, () => scope.slots.register<Controls>({ name: pane, key, inject }, AccountPane))
}
