import { useCallback, useEffect, useRef, useState } from 'react'
import { planId, planName, route, type Action, type PlanStatus } from '../provider-chatgpt/contracts.ts'
import type { Provider } from '../core/catalog.ts'
import type { Translate } from './locales.ts'

export const planOwner = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')

export function signInLink(value: string) {
  const url = new URL(value)
  if (url.origin !== 'https://auth.openai.com' || url.pathname !== '/api/accounts/authorize') throw new Error()
  return value
}

export function usePlan(account?: string | null) {
  const [status, setStatus] = useState<PlanStatus>()
  const [link, setLink] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const sequence = useRef(0)
  const changing = useRef(false)
  const run = useCallback(async (action: Action, registration?: string, language?: string) => {
    if (account === null || changing.current) return
    const current = ++sequence.current
    if (action !== 'status') {
      changing.current = true
      setBusy(true)
    }
    try {
      const result = await fetch(route + action, {
        method: 'POST', cache: 'no-store', redirect: 'error',
        headers: { 'X-OpenVulcan': '1', 'X-OpenVulcan-Login-Owner': planOwner,
          ...(language && { 'X-OpenVulcan-Language': language }),
          ...(registration ? { 'X-OpenVulcan-Registration': registration } : {}),
          ...(account && { 'X-OpenVulcan-Account': account }) },
      })
      if (!result.ok) throw new Error()
      const { authorizationUrl, ...next }: PlanStatus = await result.json()
      if (current !== sequence.current) return
      setFailed(false)
      setStatus(next)
      if (!next.pending || !authorizationUrl) setLink(undefined)
      if (authorizationUrl) {
        setLink(signInLink(authorizationUrl))
        if (action === 'start') window.open(authorizationUrl, '_blank', 'noopener,noreferrer')
      }
      return true
    } catch {
      if (current === sequence.current) setFailed(true)
      return false
    } finally {
      if (action !== 'status') {
        changing.current = false
        setBusy(false)
      }
    }
  }, [account])

  useEffect(() => {
    if (account === null) {
      setStatus(undefined)
      setLink(undefined)
      setFailed(false)
      return
    }
    const refresh = () => void run('status')
    refresh()
    window.addEventListener('focus', refresh)
    return () => {
      sequence.current++
      window.removeEventListener('focus', refresh)
    }
  }, [run, account])
  useEffect(() => {
    if (!status?.pending || busy || failed) return
    const timer = setTimeout(() => void run('status'), 1000)
    return () => clearTimeout(timer)
  }, [status, busy, failed, run])
  return { status, link, busy, failed, run }
}

export function planProvider(status?: PlanStatus): Provider {
  return { id: planId, name: planName, models: status?.models ?? [] }
}

export function AccountControls({ plan, t }: { plan: ReturnType<typeof usePlan>; t: Translate }) {
  const { status, link, busy, failed, run } = plan
  const [confirm, setConfirm] = useState(false)
  const [selected, setSelected] = useState<string>()
  const registration = selected ?? status?.registrations[0]?.id
  const action = (name: Action) => () => {
    setConfirm(false)
    if (name === 'disconnect') setSelected(undefined)
    void run(name, name === 'start' && !status?.signedIn ? registration : undefined, name === 'start' ? t('languageTag') : undefined)
  }
  const problem = status?.problem
  return <div className="ov-account" aria-live="polite">
    <p>{status?.signedIn ? status.email ?? t('connected') : t('planInfo')}</p>
    {failed && <p role="alert">{t('requestFailed')}</p>}
    {!failed && problem && <p role="alert">{t(problem === 'timeout' || problem === 'catalog' ||
      problem === 'storage' || problem === 'revoke' ? problem : 'loginFailed')}</p>}
    {status?.signedIn && !status.models.length && !problem && <p>{t('empty')}</p>}
    {!!status?.unavailable && <p>{t('unavailable')} {status.unavailable}</p>}
    <div className="ov-actions">
      {failed ? <button type="button" onClick={action('status')}>{t('retry')}</button>
        : !status ? <span>{t('loading')}</span>
        : status.pending ? <>
          {link && <a href={link} target="_blank" rel="noreferrer">{t('browser')}</a>}
          <span>{t('pending')}</span>
          <button type="button" disabled={busy} onClick={action('cancel')}>{t('cancel')}</button>
        </> : confirm ? <>
          <span>{t('confirm')}</span>
          <button type="button" disabled={busy} onClick={action('disconnect')}>{t('disconnect')}</button>
          <button type="button" onClick={() => setConfirm(false)}>{t('cancel')}</button>
        </> : <>
          {!!status.registrations.length &&
            <select aria-label={t('previous')} value={registration} disabled={busy}
              onChange={event => setSelected(event.target.value)}>
              {status.registrations.map(({ id, email }) =>
                <option key={id} value={id}>{email ?? t('previous')} · {id.slice(0, 8)}</option>)}
              <option value="">{t('another')}</option>
            </select>}
          <button className="ov-primary" type="button" disabled={busy}
            onClick={action('start')}>{status.signedIn ? t('reauthorize') : t('login')}</button>
          {status.signedIn && <button type="button" disabled={busy} onClick={action('refresh')}>{t('discover')}</button>}
          {(status.signedIn || problem === 'storage') &&
            <button type="button" disabled={busy} onClick={() => setConfirm(true)}>{t('disconnect')}</button>}
        </>}
    </div>
  </div>
}
