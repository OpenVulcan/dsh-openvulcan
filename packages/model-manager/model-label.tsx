import { useSyncExternalStore, type ReactNode } from 'react'
import { modelKey } from '../core/catalog.ts'
import { readInputs, type NativeModel } from '../harness/directory.ts'
import { ProviderIcon } from './icon.tsx'
import { Modality } from './modality.tsx'
import type { Translate } from './locales.ts'
import type { PickerCatalog } from './selector.ts'

export interface LabelOwner {
  placement: 'trigger' | 'menu' | 'option'
  provider: { id: string; name: string }
  model: NativeModel & { badge?: { text: string | Record<string, string>; tone: string } }
}

// Only the visible list requests capabilities, once per catalog, never once per row.
// 仅展开模型列表时按目录查询输入能力，过滤或移动选中行不会逐个请求模型。
export function pickerInputs(catalog: PickerCatalog) {
  let snapshot: Awaited<ReturnType<typeof readInputs>> | undefined
  let previous: ReturnType<PickerCatalog['getSnapshot']>['value'] | undefined
  let controller: AbortController | undefined
  const listeners = new Set<() => void>()
  function refresh() {
    const current = catalog.getSnapshot().value
    if (current === previous) return
    previous = current
    controller?.abort()
    snapshot = undefined
    listeners.forEach(fn => fn())
    if (!current || !listeners.size) return
    const { signal } = controller = new AbortController()
    void readInputs(signal).then(next => {
      if (signal.aborted) return
      snapshot = next
      listeners.forEach(fn => fn())
    }).catch(() => { if (!signal.aborted) previous = undefined })
  }
  return {
    attach() {
      const off = catalog.subscribe(refresh)
      return () => { controller?.abort(); off(); listeners.clear() }
    },
    subscribe(fn: () => void) {
      listeners.add(fn)
      if (!controller || controller.signal.aborted) previous = undefined
      refresh()
      return () => { listeners.delete(fn) }
    },
    get: (key: string) => snapshot?.get(key)?.includes('image') ?? false,
  }
}

type LabelProps = LabelOwner & { inputs: ReturnType<typeof pickerInputs>; translate: Translate }

function ImageHint({ inputs, provider, model, translate }: LabelProps) {
  const key = modelKey(provider, model)
  const image = useSyncExternalStore(inputs.subscribe, () => inputs.get(key))
  return image ? <Modality icon="image" label={translate('imageIn')} /> : null
}

export function PickerModelLabel(props: LabelProps) {
  return <ModelLabel {...props} hint={<ImageHint {...props} />} />
}

export function ModelLabel(props: LabelOwner & { translate: Translate; hint?: ReactNode }) {
  const { placement, provider, model: { name, id, badge }, translate } = props
  const text = badge?.text
  const tag = text && <span className="ov-model-badge" data-tone={badge.tone}>
    {typeof text === 'string' ? text : text[translate('languageTag')] ?? text.en}
  </span>
  if (placement === 'trigger') return <>{tag}{name}</>
  const menu = placement === 'menu'
  return <span className={menu ? 'ov-menu-model' : 'ov-option-model'}>
    {menu && <ProviderIcon id={provider.id} name={provider.name} size={24} />}
    <span className="ov-model-copy"><strong>{name}{tag}</strong><small>{provider.name}</small></span>
    {!menu && <span className="ov-model-id"><code title={id}>{id}</code>{props.hint}</span>}
  </span>
}
