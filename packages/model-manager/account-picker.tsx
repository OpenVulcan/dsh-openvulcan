import { switchWithThreshold, ThresholdDock } from './threshold-dock.tsx'
import { BotContext, type ContextRow } from './bot-context.tsx'
import { useCallback, useSyncExternalStore, type ComponentType } from 'react'
import { goSupplementId, accountRouteIds, originalAccountId, unboundAccount, codexId, type AccountDirectory } from '../accounts/contracts.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import type { Directory } from '../harness/directory.ts'
import { modelAdmitted, section } from '../core/catalog.ts'
import { bindSelector, type PickerAccounts, type PickerCatalog, type Preferences } from './selector.ts'
import { ProviderIcon } from './icon.tsx'
import { accounts } from './accounts.tsx'
import type { Translate } from './locales.ts'
import { UsageButton } from './usage.tsx'
import type { ModelWorkspace } from './navigation.ts'
import { brand } from './brands.ts'
import { ReasoningScale } from './reasoning-scale.tsx'
import { effortScale, savedLevel } from './levels.ts'
import { pickerInputs, PickerModelLabel, type LabelOwner } from './model-label.tsx'
import scaleStyles from './vulcan-picker.css'
import { statStyles } from 'openvulcan:stat-pill'
import dockStyles from './dock.css'
import cards from './vulcan-cards.css'
import usageStyles from './usage.css'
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
  catalog: PickerCatalog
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
function pickerAccounts(workspace: ModelWorkspace, catalog: PickerCatalog) {
  const { usage } = workspace
  const listeners = new Set<() => void>()
  let data: AccountDirectory | null | undefined
  function publish(value: AccountDirectory | null) {
    data = value
    for (const listener of listeners) listener()
  }
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    getSnapshot: () => data,
    attach() {
      let revision = -1
      let ready = -1
      workspace.preview = () => ({
        directory: catalog.getSnapshot().value,
        info: ready === usage.generation() && data ? { sources: data.sources, accounts: data.accounts } : undefined,
      })
      const update = () => {
        const current = usage.generation()
        if (revision === current) return
        revision = current
        void accounts().catch(() => null).then(value => {
          if (revision === current) { ready = current; publish(value) }
        })
      }
      // A successful settings reload can recover a failed picker lookup without another credential event.
      // 设置页重试成功时，选择器无需等下次凭据变动就能恢复。
      workspace.recoverPicker = (value, generation) => {
        if (data === null && revision === generation) { ready = generation; publish(value) }
      }
      update()
      const off = usage.subscribe(update)
      return () => { revision = -1; off(); workspace.recoverPicker = workspace.preview = undefined }
    },
  }
}

function useChoices({ modelDirectory: { store }, translate: t, directory, preferences }: Props) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot)
  const info = useSyncExternalStore(directory.subscribe, directory.getSnapshot)
  const flags = useSyncExternalStore(useCallback(fn => preferences.subscribe(fn), [preferences]),
    () => preferences.getSnapshot()).value
  const selected = info?.accounts.find(row => row.id === state.current?.provider)
  const base = selected?.provider ?? (state.current ? originalAccountId(state.current.provider, info) : undefined)
  const extra = info?.accounts.filter(row => row.provider === base) ?? []
  const source = info?.sources.find(s => s.id === base)
  const original = source?.originalLabel
  const originalId = base && (accountRouteIds(base, info).find(id => state.groups.find(g => g.id === id)
    ?.models.some(m => m.id === state.current?.model)) ?? base)
  const choices = base && (extra.length || original) ? [
    ...(source?.managed || source?.hasProfile === false ? [] : [{ id: originalId!, label: original ?? t('originalAccount'), blocked: false, ready: true }]),
    ...extra.map(row => row.unnamed ? { ...row, label: t('originalAccount') } : row),
  ].filter(row => !flags || !state.current || modelAdmitted(flags, row.id, state.current.model, base, originalAccountId(row.id, info), originalAccountId(goSupplementId, info) === base)) : []
  return { ...state, info, base, choices, defaults: flags?.reasoningDefaults,
    caption: selected?.unnamed ? t('originalAccount') : selected?.label ?? original ?? t('originalAccount') }
}

function AccountOption(props: Props & Options) {
  const { translate: t, workspace, locked, openPane, dismiss } = props
  const { choices, caption, base, current, groups, defaults } = useChoices(props)
  const model = groups.find(g => g.id === current?.provider)?.models.find(m => m.id === current?.model)
  const saved = current && savedLevel(current, model?.reasoning, defaults)
  const scale = current && effortScale(base ?? current.provider, model?.reasoning, current.reasoningEffort, t, saved ?? undefined)
  async function choose(index: number) {
    const snapshot = props.modelDirectory.store.getSnapshot()
    if (locked || !current || snapshot.pending || snapshot.current !== current || !scale || index === scale.selected) return
    const level = scale.levels[index]
    if (!level) return
    try {
      const result = await props.modelDirectory.select({ provider: current.provider, model: current.model,
        ...(level.id === undefined || (!saved && index === scale.standard) ? {} : { reasoningEffort: level.id }) })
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
  const account = originalAccountId(id, info)
  const service = extra?.provider ?? account
  const source = info?.sources.find(s => s.id === service)
  const name = source?.name ?? groups.find(g => g.id === id)?.name ?? id
  const spec = extra && (!extra.ready || extra.blocked) ? undefined : source?.usage
  if (unboundAccount(id, info)) return null
  const label = extra?.unnamed ? t('originalAccount') : extra?.label ?? source?.originalLabel ??
    (service === planId ? 'ChatGPT' : service === codexId ? 'Codex' : brand(service, name).name)
  return <UsageButton key={JSON.stringify([props.session, id, current.model])} id={account} store={store}
    model={current.model} spec={spec?.bar === 'off' ? undefined : spec} namespace={source?.usageNamespace}
    name={name} label={label} service={service} source={source} t={t} openModels={() => workspace.open(service, current)} />
}

// Share the conversation controls without creating a fake DSH session or changing its writer.
export type PickerExtras = {
  preferences: Preferences
  switchModel(session: string, directory: ModelDirectory, input: Selection, signal: AbortSignal,
    apply: () => Promise<{ ok: boolean }>): ReturnType<typeof switchWithThreshold>
  context(rows: ContextRow[], t: (key: string) => string): React.ReactNode
  render(slot: string, owner: object, modelDirectory: ModelDirectory, id: string): React.ReactNode
}
export function installPicker(scope: Scope, translate: Translate, workspace: ModelWorkspace,
  share?: (extras: PickerExtras) => () => void) {
  const preferences = scope.configForms.get(section)
  const directory = pickerAccounts(workspace, scope.modelDirectories.catalogState)
  const inputs = pickerInputs(scope.modelDirectories.catalogState)
  scope.effect(inputs.attach, 'OpenVulcan picker inputs')
  scope.effect(directory.attach, 'OpenVulcan selector accounts')
  scope.effect(() => bindSelector(scope.modelDirectories.catalogState, preferences, directory),
    'OpenVulcan conversation model visibility')
  // The menu lives in a portal and can open without a usage dock or a Vulcan skin.
  // 选模菜单在独立弹层中，未挂载用量条或关闭主题时也需要自己的样式。
  scope.effect(() => {
    const sheet = document.createElement('style')
    sheet.textContent = [statStyles, cards, usageStyles, dockStyles, scaleStyles, pickerStyles].join('\n')
    document.head.appendChild(sheet)
    return () => sheet.remove()
  }, 'OpenVulcan model picker styles')
  const controls = (session: string, modelDirectory: ModelDirectory) => ({
    session, inputs, catalog: scope.modelDirectories.catalogState, modelDirectory, translate, workspace, preferences, directory,
  })
  const inject = (session: string) => controls(session, scope.modelDirectories.directoryFor(session))
  for (const name of ['conversation.composer.dock', 'conversation.hero.options']) {
    scope.slots.inject(name, () => scope.slots.register({ name, id: 'openvulcan-usage', order: -1, inject }, UsageDock))
  }
  const label = 'conversation.input.model.label'
  scope.slots.inject(label, () => scope.slots.register<LabelOwner>({ name: label, inject }, PickerModelLabel))
  const options = 'conversation.input.model.options'
  const pane = 'conversation.input.model.pane'
  scope.slots.inject(options, () => scope.slots.register<Options>({ name: options, id: key, order: 10, inject }, AccountOption))
  if (share) scope.effect(() => share({
    preferences,
    switchModel(session, directory, input, signal, apply) {
      return switchWithThreshold(controls(session, directory), input, signal, apply)
    },
    context(rows, t) {
      return <BotContext rows={rows} controls={controls} t={t} />
    },
    render(slot, owner, modelDirectory, id) {
      const props = controls(id, modelDirectory)
      if (slot === label) return <PickerModelLabel {...props} {...owner as LabelOwner} />
      if (slot === options) return <AccountOption {...props} {...owner as Options} />
      if (slot === pane) return <AccountPane {...props} {...owner as Controls} />
      return null
    },
  }), 'OpenVulcan independent composer model controls')
  scope.slots.inject(pane, () => scope.slots.register<Controls>({ name: pane, key, inject }, AccountPane))
}
