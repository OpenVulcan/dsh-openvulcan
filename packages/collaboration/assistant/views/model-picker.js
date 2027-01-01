import * as React from 'react'
import { withSwitchLevel } from '../../../model-manager/levels.ts'

export const ModelRuntime = React.createContext(null)
const h = React.createElement
const slot = 'conversation.input.model'
const noop = () => () => {}
const noTeam = () => false

export function ContextWindow({ rows, targets }) {
  const { picker, t } = React.useContext(ModelRuntime)
  const extras = React.useSyncExternalStore(picker.subscribe, picker.get)
  const speakers = targets?.length ? rows?.filter(r => targets.includes(r.bot)) : rows
  return speakers?.length && extras?.context ? extras.context(speakers, t) : null
}

// Both policy editors read the live, already filtered composer catalog.
function useCatalog() {
  const { ctx } = React.useContext(ModelRuntime)
  const store = ctx.modelDirectories.catalogState
  React.useEffect(() => {
    if (!store.getSnapshot().value) void ctx.modelDirectories.readCatalog()
  }, [store, ctx])
  return React.useSyncExternalStore(fn => store.subscribe(fn), () => store.getSnapshot())
}

export function useBotModels() {
  const { value, error } = useCatalog()
  return React.useMemo(() => ({
    data: value?.groups.flatMap(group => group.models.map(item => ({
      provider: group.id, providerName: group.name, model: item.id, name: item.name,
    }))), error,
  }), [value, error])
}

export function ModelMenu({ model, onModel, disabled, inherited, bot, ceiling, session }) {
  const { ctx, picker, t, useMobile, useDocumentPortal } = React.useContext(ModelRuntime)
  const catalog = useCatalog()
  const extras = React.useSyncExternalStore(picker.subscribe, picker.get)
  const entry = React.useSyncExternalStore(fn => ctx.slots.subscribe(slot, fn), () => ctx.slots.entriesOfSlot(slot)[0])
  const [pending, setPending] = React.useState(null)
  const saving = React.useRef(false)
  const id = React.useId()
  const following = !model || model.isDefault === true
  const current = (following ? inherited ?? model ?? catalog.value?.default : model) ?? null
  const allowed = (provider, model) => !ceiling || ceiling.some(m => m.provider === provider && m.model === model)
  const groups = (catalog.value?.groups ?? []).flatMap(group => {
    const models = group.models.filter(m => allowed(group.id, m.id))
    return models.length ? [{ ...group, models }] : []
  })
  const state = { current, groups, status: catalog.status, failures: catalog.value?.failures ?? [],
    pending, error: catalog.error ?? null }
  const latest = React.useRef(state)
  latest.current = state
  const switching = React.useRef()
  const fallback = bot ? inherited : catalog.value?.default
  React.useLayoutEffect(() => () => switching.current?.abort(),
    [session, current?.provider, current?.model, fallback?.provider, fallback?.model, extras])
  async function save(input) {
    if (disabled || saving.current) return { ok: false, error: { message: t('error.conflict') } }
    const live = ctx.modelDirectories.catalogState.getSnapshot().value
    const target = input && live?.groups.find(g => g.id === input.provider)?.models.find(m => m.id === input.model)
    if (input && (!allowed(input.provider, input.model) || !target || (input.reasoningEffort && !target.reasoning?.efforts.some(e => e.id === input.reasoningEffort))))
      return { ok: false, error: { message: t('error.model_unavailable') } }
    saving.current = true
    setPending(input ?? current)
    try {
      const selected = input && withSwitchLevel(input, current, live.groups,
        extras?.preferences.getSnapshot().value?.reasoningDefaults, live.default)
      const apply = async () => (await onModel(selected)) ? { ok: true } :
        { ok: false, error: { message: t('error.model_unavailable') } }
      const targetModel = selected ?? fallback
      if (!session || !extras?.switchModel || !targetModel) return await apply()
      switching.current = new AbortController()
      return await extras.switchModel(session, modelDirectory, targetModel, switching.current.signal, apply)
    } finally {
      switching.current = undefined
      saving.current = false
      setPending(null)
    }
  }
  // Reuse DSH's live ModelSelect and document portal. Its normal inject(session)
  // owns the ordinary session writer, so supply a controlled Bot directory instead.
  const modelDirectory = { store: { getSnapshot: () => latest.current, subscribe: noop }, select: save }
  function renderSlot(key, owner, options) {
    const body = extras?.render(key, owner, modelDirectory, id) ?? options?.fallback
    if (key !== slot + '.options') return body
    return h(React.Fragment, null, body, h('button', {
      className: 'ov-picker-row ov-bot-follow', type: 'button', role: 'menuitemradio',
      'aria-checked': following, disabled: owner.locked, 'data-memory': 'bot-follow-default',
      onClick: async () => {
        if (following) return owner.dismiss()
        const result = await save()
        if (result.ok) owner.dismiss()
        else owner.reportFailure(result.error.message)
      },
    }, h('span', null, t(ceiling ? 'crew.memberDefault' : 'hostDefault')), following && h('span', { 'aria-hidden': true }, '✓')))
  }
  return h('div', { className: 'ov-bot-native-model', 'data-memory': bot ? 'crew-model' : 'cobotModel' },
    current && !allowed(current.provider, current.model) && h('small', { role: 'alert' }, t('crew.excludedModel')),
    entry ? h(entry.component, {
      locked: disabled, available: true, directory: modelDirectory.store,
      load: () => ctx.modelDirectories.readCatalog(), select: save,
      resolveText: text => ctx.locale.resolveText(text), t: ctx.locale.bind(entry.locale),
      useProjection: noTeam, useMobile, useDocumentPortal, renderSlot,
    }) : h('small', { role: 'status' }, t('noModels')))
}
