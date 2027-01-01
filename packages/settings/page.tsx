import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Translate } from '../model-manager/locales.ts'
import type { settingsNavigation } from './navigation.ts'
import { vulcanSymbol } from '../core/brand.ts'
import { DARK, LIGHT } from '../theme/palette.ts'
import styles from './page.css'

const badge = (ink: string) => 'url("data:image/svg+xml,' + encodeURIComponent(vulcanSymbol(ink, 12, 14)) + '")'
const marks = `[data-ov-settings] { --ov-native-mark: ${badge(LIGHT.ink)}; }
  body[data-ds-dark-theme] [data-ov-settings] { --ov-native-mark: ${badge(DARK.ink)}; }`

interface Props {
  t: Translate
  navigation: ReturnType<typeof settingsNavigation>
  actionSlot: string
  renderSlot(name: string, props: object): ReactNode
  renderFactorySlot(name: 'settings.section.view', props: { id: string; close(): void }): ReactNode
}

const paths: Record<string, string> = {
  'openvulcan-detection': 'M3 10a9 9 0 0 1 18 1m-18 3c2-1 1-8 8-9m3 .3c5 1.5 6 7.7 4 13M6 17c.8-1.6 1-7.7 5-8.5s6 4 3.5 12M9 20c-1.4-2.7 1.8-5 2-8m.6 5-.6 4',
  'openvulcan-optimization': 'M9 17H7l-4 4V4h18v6M11 20v-4m5 4v-7m5 7v-9',
  'openvulcan-memory': 'M5 3h14v18H5q-2 0-2-2V5q0-2 2-2ZM7 3v18m4-9h4m-4 4h3M13 3v5l2-1 2 1V3',
  'openvulcan-collaboration': 'M3 3h6v6H3zM15 15h6v6h-6zM6 9v6q0 3 3 3h6M9 6h6q3 0 3 3v1m-3-1 3 3 3-3',
  'openvulcan-archive': 'M3 4h18v4H3zM5 8v12h14V8m-9 4h4',
  'openvulcan-notifications': 'M9 18H3.5c2-2 2.5-4 2.5-8a6 6 0 0 1 12 0c0 4 .5 6 2.5 8H9Zm3-16v2m-2 17q2 2 4 0',
  'openvulcan-usage': 'M3 3v18h18M8 16v-5m5 5V5m5 11V8',
  back: 'M20 12H4m7-7-7 7 7 7',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5.5 5 5',
  account: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1',
  models: 'm12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
  'openvulcan-environment': 'M7 3H6a2 2 0 0 0-2 2v4q0 3-2 3 2 0 2 3v4a2 2 0 0 0 2 2h1M17 3h1a2 2 0 0 1 2 2v4q0 3 2 3-2 0-2 3v4a2 2 0 0 1-2 2h-1M12 5.5v13M15 8h-4a2 2 0 0 0 0 4h2a2 2 0 0 1 0 4H9',
  'openvulcan-skills': 'M12 6Q7 3 2 4v15q5-1 10 2 5-3 10-2V4Q17 3 12 6Zm0 0v15M6 9l2.5 2.5L6 14',
  'openvulcan-project-groups': 'M3 3v13a2 2 0 0 0 2 2h4M3 7h6M9 3h5l2 2h5v6H9zM9 14h5l2 2h5v5H9z',
  'agent-presets': 'm5 16 6-11a1.2 1.2 0 0 1 2 0l6 11M7 18h10M7 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Zm15 0a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  'remote-connection': 'M3 4h18v12H3zM12 16v4m-5 0h10M6 8l2.5 2L6 12m5 0h4',
  general: 'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h4m4 0h10M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm-7 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
}

export function CollaborationIcon({ size }: { size: number }) {
  return <Icon name="openvulcan-collaboration" size={size} />
}

export function UsageIcon({ size }: { size: number }) {
  return <Icon name="openvulcan-usage" size={size} />
}

export function ModelsIcon({ size }: { size: number }) {
  return <Icon name="models" size={size} />
}

export function EnvironmentIcon({ size }: { size: number }) {
  return <Icon name="openvulcan-environment" size={size} />
}

export function SkillsIcon({ size }: { size: number }) {
  return <Icon name="openvulcan-skills" size={size} />
}

function Icon({ name, size = 17 }: { name: string; size?: number }) {
  return <svg className="lucide" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={paths[name] ?? paths.general} />
  </svg>
}

export function SettingsPage({ navigation, t, renderSlot, renderFactorySlot, actionSlot }: Props) {
  useSyncExternalStore(navigation.subscribe, navigation.snapshot)
  const [query, setQuery] = useState('')
  const back = useRef<HTMLButtonElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const rows = navigation.sections()
  const active = rows.find(row => row.id === navigation.current()) ?? rows[0]
  const custom = active?.slot
  const filter = query.trim().toLowerCase()
  const matches = rows.filter(row => row.label.toLowerCase().includes(filter) || row.id.includes(filter))
  useEffect(() => {
    const target = back.current?.getClientRects().length ? back.current : search.current
    target?.focus({ preventScroll: true })
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.repeat || event.defaultPrevented || event.isComposing ||
        document.querySelector('dialog[open], [aria-modal="true"], [role="menu"], [role="listbox"], [aria-expanded="true"][aria-haspopup]')) return
      navigation.back()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [navigation])

  return <main data-ov-settings="" aria-label={t('settingsTitle')}>
    <style>{styles+marks}</style>
    <nav aria-label={t('settingsTitle')}>
      <button type="button" className="ov-settings-back" ref={back} onClick={navigation.back}>
        <Icon name="back" />{t('returnToChat')}
      </button>
      <label className="ov-settings-search">
        <Icon name="search" />
        <input ref={search} type="search" value={query} placeholder={t('searchSettings')} aria-label={t('searchSettings')}
          onChange={event => setQuery(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape' && query) { event.preventDefault(); setQuery('') }
            if (event.key === 'Enter' && matches[0]) navigation.select(matches[0].id)
          }} />
      </label>
      <div className="ov-settings-links">
        {(['accountGroup', 'appGroup'] as const).map(group => {
          const items = matches.filter(row => (row.id === 'account') === (group === 'accountGroup'))
          return !!items.length && <div className="vk-nav-section" key={group} role="group" aria-label={t(group)}>
            <div className="ov-settings-group vk-nav-group">{t(group)}</div>
            {items.map(({ id, label, slot }) => <button type="button" className="vk-nav-item" key={id} aria-current={active?.id === id ? 'page' : undefined}
              onClick={() => navigation.select(id)}>
              <Icon name={id} />{label}
              {slot && <span className="ov-settings-mark" title="OpenVulcan" aria-hidden="true" />}
            </button>)}
          </div>
        })}
        {!matches.length && <p role="status">{t('noSettings')}</p>}
      </div>
    </nav>
    <div className="ov-settings-pane vk-atmosphere" key={active?.id} data-ov-settings-section={active?.id}>
      <div className="ov-settings-body">
        <header className="ov-settings-heading">
          <h1>{active?.label ?? t('settingsTitle')}</h1>
          {renderSlot(actionSlot, {})}
        </header>
        {custom ? renderSlot(custom, {}) : active && renderFactorySlot('settings.section.view', { id: active.id, close: navigation.back })}
      </div>
    </div>
  </main>
}
