import { useEffect, useState } from 'react'
import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import type { WebProviderList } from '@deepseek-ai/dsh-web/types'
import type { ModelRemote } from '../harness/providers.ts'
import type { Translate } from './locales.ts'
import { ProviderIcon } from './icon.tsx'

// The host registers the providers and owns their billing, selection and credentials.
// 使用 DSH 的实时注册表及原生配置，计费和凭据仍由各自的提供方管理。
const labels = {
  'deepseek-search-api': 'providerDeepSeek', 'deepseek-official': 'providerLegacy',
  http: 'providerLocal', 'deepseek-fetch-api': 'providerDeepSeekFetch',
} as const
type Label = typeof labels[keyof typeof labels] | 'providerAuto' | 'providersFailed' | 'searchSection' | 'fetchSection'
export type WebText = (key: Label) => string
export interface WebSettings {
  ns: SettingsNamespaceView
  watch: (mount: (remote: ModelRemote) => () => void) => () => void
  text: WebText
  select(field: 'searchProvider' | 'fetchProvider', id: string): void
}

export function WebProviders({ kind, settings, disabled, t }: {
  kind: keyof WebProviderList; settings: WebSettings; disabled: boolean; t: Translate
}) {
  const { ns, watch, text, select } = settings
  const [providers, setProviders] = useState<WebProviderList>()
  const [failed, fail] = useState(false)
  const [attempt, retry] = useState(0)
  useEffect(() => watch(remote => {
    let generation = 0
    const refresh = async () => {
      const current = ++generation
      try {
        const result = await remote.web.listProviders()
        if (current !== generation) return
        if (!result.ok) throw new Error(result.error.message)
        setProviders(result.value)
        fail(false)
      } catch { if (current === generation) fail(true) }
    }
    const off = remote.$on('web/providers-changed', refresh)
    void refresh()
    return () => { generation++; off() }
  }), [watch, attempt, ns.revision])
  if (failed) return <p role="alert">{text('providersFailed')} <button type="button" onClick={() => retry(attempt + 1)}>{t('retry')}</button></p>
  if (!providers) return <p>{t('loading')}</p>
  const field = kind === 'search' ? 'searchProvider' : 'fetchProvider'
  const selected = (ns.value as Record<string, string>)[field] ?? ''
  // Keep the built-ins in the host menu order and plugins in registration order.
  // 内置选项与宿主菜单顺序一致，插件按注册顺序追加。
  const first = Object.keys(labels)
  const choices = [...first.flatMap(id => providers[kind].filter(p => p.id === id)),
    ...providers[kind].filter(p => !first.includes(p.id))].map(({ id, title }) => ({
    id, name: Object.hasOwn(labels, id) ? text(labels[id as keyof typeof labels]) : title ?? id,
  }))
  if ((ns.base as Record<string, string> | undefined)?.[field] === undefined) {
    choices.unshift({ id: '', name: text('providerAuto') })
  }
  const missing = !choices.some(c => c.id === selected)
  const brand = selected.startsWith('deepseek-') ? 'deepseek' : selected.startsWith('openvulcan/') ? selected.split('/')[1] : undefined
  return <div className="ov-web-provider" data-web-kind={kind}>
    <label htmlFor={'ov-' + field}>{text(kind === 'search' ? 'searchSection' : 'fetchSection')}</label>
    {brand && <ProviderIcon id={brand} name={brand} size={22} />}
    <select id={'ov-' + field} disabled={disabled} value={selected} onChange={event => select(field, event.target.value)}>
      {missing && <option value={selected} disabled>{selected} · {t('inactive')}</option>}
      {choices.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
    <small>{t('mediaWebHint')}</small>
  </div>
}
