import { useSyncExternalStore } from 'react'
import type { notifications } from './client.ts'
import type { NoticeText } from './locales.ts'
import styles from './page.css'

export interface NoticeProps { store: ReturnType<typeof notifications>; t: NoticeText }

export function NotificationsPage({ store, t }: NoticeProps) {
  const { settings, permission, busy, feedback } = useSyncExternalStore(store.subscribe, store.snapshot)
  const ready = settings.enabled && permission === 'granted'
  const toggle = (key: keyof typeof settings, hint?: string) =>
    <div className="ov-notice-row">
      <div>{t(key)}{hint && <small>{hint}</small>}</div>
      <button type="button" role="switch" className="vk-switch" data-state={settings[key] ? 'checked' : 'unchecked'}
        aria-label={t(key)} aria-checked={settings[key]} onClick={() => store.toggle(key)}
        disabled={key === 'enabled' && (busy || (!settings.enabled && permission === 'unsupported'))} />
    </div>
  return <div data-ov-notifications="">
    <style>{styles}</style>
    <section>
      <h3>{t('system')}</h3>
      <div>
        {toggle('enabled', t('hint'))}
        <div className="ov-notice-row ov-notice-permission">
          <div>{t('permission')}<span data-permission={permission}>{t(permission)}</span>
            {permission === 'denied' && <small>{t('blocked')}</small>}
          </div>
          <div className="ov-notice-actions">
            {settings.enabled && !ready && <button type="button" disabled={busy}
              onClick={permission === 'default' ? store.request : store.refresh}>
              {t(permission === 'default' ? 'allow' : 'recheck')}
            </button>}
            <button type="button" disabled={!ready || busy} onClick={store.test}>
              <svg width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="1.8"
                strokeLinejoin="round" aria-hidden="true"><path d="M22 2 2 10l8 4 4 8 8-20ZM10 14 22 2" /></svg>
              {t('test')}
            </button>
          </div>
        </div>
        {feedback && <small role="status">{t(feedback)}</small>}
      </div>
    </section>
    <section>
      <h3>{t('categories')}</h3>
      <div>{toggle('completed')}{toggle('error')}<small>{t('exclude')}</small></div>
    </section>
    <section>
      <h3>{t('privacy')}</h3>
      <div>{toggle('showTitle', t('private'))}</div>
    </section>
  </div>
}
