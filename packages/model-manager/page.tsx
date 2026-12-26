import { useCallback, useEffect, useRef, useState } from 'react'
import { section, enabled, modelKey, type Provider } from '../core/catalog.ts'
import { readSettings, setModel, type Remote, type Snapshot } from '../harness/settings.ts'
import { modelDescriptions, type Translate } from './locales.ts'
import { AccountControls, planProvider, usePlan } from './plan.tsx'
import { planId } from '../provider-chatgpt/contracts.ts'
import styles from './styles.css'

export function Mark() {
  return <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
    <path d="M1 5h5.6l5.6 9.3L17.8 5H23L12.2 22z" />
    <path d="M9.1 4.8 12.2 1l3.1 3.8-3.1 5.1z" />
  </svg>
}

interface Props { t: Translate; remote: Remote; providers: readonly Provider[] }

export function ModelPage({ remote, providers, t }: Props) {
  const plan = usePlan()
  const [view, setView] = useState<Snapshot>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  const reload = useCallback(async () => {
    const request = ++generation.current
    try {
      const next = await readSettings(remote)
      if (request === generation.current) setView(next)
    } catch (reason) {
      if (request === generation.current) {
        setView(undefined)
        setError(String(reason))
      }
    }
  }, [remote])

  useEffect(() => {
    const off = remote.$on('settings/document-updated', ns => {
      if (ns === section) void reload()
    })
    void reload()
    return () => { generation.current++; off() }
  }, [remote, reload])

  async function toggle(id: string, value: boolean) {
    if (!view?.writable || busy) return
    setBusy(true)
    setError('')
    const request = ++generation.current
    try {
      const next = await setModel(remote, view, id, value)
      if (request === generation.current) setView(next)
    } catch (reason) {
      // Refresh on a conflict without replaying a stale edit.
      // 冲突时只刷新，不用旧页面的值覆盖其他窗口的修改。
      setError(String(reason))
      await reload()
    } finally {
      setBusy(false)
    }
  }

  return <section className="ov-models" aria-busy={busy}>
    <style>{styles}</style>
    <header><h2>{t('title')}</h2><p>{t('intro')}</p></header>
    {error && <p role="alert">{error} <button type="button" onClick={() => {
      setError('')
      void reload()
    }}>{t('retry')}</button></p>}
    {!view && !error && <p>{t('loading')}</p>}
    {view && !view.writable && <p>{t('readonly')}</p>}
    {view && [planProvider(plan.status), ...providers].map(provider => {
      const isPlan = provider.id === planId
      const active = provider.models.filter(model => enabled(provider, model, view.models)).length
      return <article key={provider.id}>
        <div className="ov-head">
          <span className="ov-mark"><Mark /></span>
          <strong>{provider.name}</strong>
          <span className="ov-badge">{isPlan ? t('plan') : t('local')}</span>
          {provider.models.length > 0 &&
            <span className="ov-total">{active} / {provider.models.length} {t('enabled')}</span>}
        </div>
        {isPlan && <AccountControls t={t} plan={plan} />}
        {provider.models.map(model => {
          const key = modelKey(provider, model)
          const checked = enabled(provider, model, view.models)
          const description = modelDescriptions[key]
          return <div key={key} className="ov-row">
            <div>
              <strong>{model.name}</strong>
              <p>{description ? t(description) : model.description}</p>
            </div>
            <button type="button" role="switch" aria-label={model.name} aria-checked={checked}
              disabled={busy || !view.writable} onClick={() => void toggle(key, !checked)} />
          </div>
        })}
      </article>
    })}
    <p className="ov-note">{t('note')}</p>
  </section>
}
