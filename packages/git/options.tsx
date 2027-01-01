import { useEffect, useRef, useState } from 'react'
import { refreshRange, fetchRange, type SyncOptions } from './contracts.ts'
import type { Text } from './locales.ts'
import { api } from './updates.ts'

type Result = { options: SyncOptions; invalid: boolean }

export function Options({ t, sessionId, close }: { t: Text; sessionId: string; close: () => void }) {
  const [value, update] = useState<SyncOptions>()
  const minutes = useRef<number>(undefined)
  const [invalid, setInvalid] = useState(false)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const request = { sessionId, repo: 0, action: 'preferences' } as const
  useEffect(() => {
    const controller = new AbortController()
    void api<Result>(request, controller.signal)
      .then(({ options, invalid }) => {
        minutes.current = options.fetchMinutes
        update(options)
        setInvalid(invalid)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => controller.abort()
  }, [sessionId])
  async function save() {
    if (!value || saving) return
    setSaving(true)
    try {
      await api({ ...request, preferences: value }, AbortSignal.timeout(10000))
      close()
    } catch {
      setFailed(true)
      setSaving(false)
    }
  }
  return (
    <form
      className="ovg-options"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <h4>{t('options')}</h4>
      {value && (
        <fieldset disabled={saving}>
          <label>
            {t('interval')}
            <input
              data-ovg="interval"
              type="number"
              {...refreshRange}
              required
              value={value.refreshSeconds || ''}
              onChange={(e) => update({ ...value, refreshSeconds: Number(e.target.value) })}
            />
          </label>
          <label>
            {t('autoFetch')}
            <input
              role="switch"
              data-ovg="autoFetch"
              type="checkbox"
              checked={value.autoFetch}
              onChange={(e) =>
                update({ ...value, autoFetch: e.target.checked, fetchMinutes: minutes.current ?? value.fetchMinutes })
              }
            />
          </label>
          {value.autoFetch && (
            <label>
              {t('fetchInterval')}
              <input
                data-ovg="fetch"
                type="number"
                {...fetchRange}
                required
                value={value.fetchMinutes || ''}
                onChange={(e) => {
                  if (e.target.validity.valid) minutes.current = e.target.valueAsNumber
                  update({ ...value, fetchMinutes: Number(e.target.value) })
                }}
              />
            </label>
          )}
          <p>{t('optionsHint')}</p>
        </fieldset>
      )}
      {invalid && <p role="alert">{t('invalidOptions')}</p>}
      {failed && <p role="alert">{t('optionsError')}</p>}
      <footer>
        <button type="button" disabled={saving} onClick={close}>
          {t('cancel')}
        </button>
        <button type="submit" data-ovg="save" className="ovg-primary" disabled={!value || saving}>
          {t('save')}
        </button>
      </footer>
    </form>
  )
}
