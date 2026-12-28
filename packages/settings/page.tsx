import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { Translate } from '../model-manager/locales.ts'
import type { settingsNavigation } from './navigation.ts'
import styles from './page.css'
import skillsIcon from '../openvulcan/icons/skills.png'
import environmentIcon from '../openvulcan/icons/environment.png'
import projectGroupsIcon from '../openvulcan/icons/project-groups.svg'

interface Props {
  t: Translate
  navigation: ReturnType<typeof settingsNavigation>
  actionSlot: string
  renderSlot(name: string, props: object): ReactNode
  renderFactorySlot(name: 'settings.section.view', props: { id: string; close(): void }): ReactNode
}

const paths: Record<string, string> = {
  back: 'M20 12H4m7-7-7 7 7 7',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0Zm-2 5.5 5 5',
  account: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1',
  models: 'm12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
  'agent-presets': 'm5 16 6-11a1.2 1.2 0 0 1 2 0l6 11M7 18h10M7 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Zm15 0a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0Z',
  'remote-connection': 'M3 4h18v12H3zM12 16v4m-5 0h10M6 8l2.5 2L6 12m5 0h4',
  general: 'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h4m4 0h10M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm6 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm-7 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
}

export function EnvironmentIcon({ size }: { size: number }) {
  return <Icon name="openvulcan-environment" size={size} />
}

export function SkillsIcon({ size }: { size: number }) {
  return <Icon name="openvulcan-skills" size={size} />
}

function Icon({ name, size = 17 }: { name: string; size?: number }) {
  if (name === 'openvulcan-project-groups') return <img aria-hidden="true" alt="" width={size} height={size} src={projectGroupsIcon} />
  if (name === 'openvulcan-skills' || name === 'openvulcan-environment') {
    return <img aria-hidden="true" alt="" width={size} height={size} src={name === 'openvulcan-skills' ? skillsIcon : environmentIcon} />
  }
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
  const custom = active?.id === 'models' ? navigation.models()
    : active && navigation.extra(active.id)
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
    <style>{styles}</style>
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
            {items.map(({ id, label }) => <button type="button" className="vk-nav-item" key={id} aria-current={active?.id === id ? 'page' : undefined}
              onClick={() => navigation.select(id)}><Icon name={id} />{label}</button>)}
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
