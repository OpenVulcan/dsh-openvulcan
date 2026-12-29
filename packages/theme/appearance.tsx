import { useCallback, useState, useSyncExternalStore, type ComponentType } from 'react'
import { section } from '../core/catalog.ts'
import type { SettingsContext, settingsNavigation } from '../settings/navigation.ts'
import type { Translate } from '../model-manager/locales.ts'
import { connectTheme, saveAppearance, type Form, type ThemeContext } from './controller.ts'
import { VULCAN_THEME_IDS, type Appearance, type VulcanThemeId } from './options.ts'
import { PALETTES } from './themes.ts'
import { WorkspaceBar, WorkspaceProject } from './workspace-bar.tsx'
import bar from './workspace-bar.css'
import panels from './workspace-panels.css'
import styles from './appearance.css'
import kit from './vulcan-kit.css'
import settings from './vulcan-settings.css'

type Props = { form: Form<Appearance>; t: Translate }
export interface AppearanceContext extends ThemeContext, Pick<SettingsContext, 'layout'> {
  effect(setup: () => () => void, label: string): void
  theme: ThemeContext['theme'] & { setFontSize(role: 'text', px: number): void }
  locale: Omit<SettingsContext['locale'], 'getSnapshot'> & {
    getSnapshot(): { revision: number; active: string; locales: readonly { id: string; label: string }[] }
    setLocale(id: string): void
    bind(name: 'settings.locale'): (key: 'language.title') => string
    bind(name: 'settings.theme'): (key: 'fontSize.text.title') => string
    bind(name: 'conversation'): (key: 'workspace.defaultName') => string
    bind(name: 'sidebar'): (key: 'toggle.open' | 'toggle.collapse') => string
  }
  get(name: 'settingsNavigation'): { open(target: { section: string }): void } | undefined
  slots: {
    inject(name: string, setup: () => () => void): void
    subscribe(name: 'plugins.tab', listener: () => void): () => void
    entriesOfSlot(name: 'plugins.tab'): readonly { options: { id: string } }[]
    entriesOfSlot(name: 'sidebar.panellist'): readonly { options: { id: string; label: string | (() => string) } }[]
    register<P, Host extends keyof P = never>(slot: {
      name: string; id?: string; order?: number; priority?: number; label?: () => string; inject(): Omit<P, Host>
    }, component: ComponentType<P>): () => void
  }
}

function Preview({ id }: { id: VulcanThemeId }) {
  const p = PALETTES[id]
  return <svg aria-hidden="true" viewBox="0 0 128 62" preserveAspectRatio="none">
    <rect width="128" height="62" fill={p.ground} />
    {id === 'vulcan-command' && <path d="M40 15H128 M40 30H128 M40 45H128 M55 0V62 M70 0V62 M85 0V62 M100 0V62 M115 0V62"
      stroke={p.lineSoft} fill="none" />}
    <path d="M0 0H38V62H0Z" fill={p.ground2} />
    <path d="M38 0V62" stroke={p.line} />
    <path d="M6 8H32V14H6Z" fill={p.ink} />
    <path d="M4 21H34V29H4Z" fill={p.select} />
    <path d="M4 21V29" stroke={p.ember} strokeWidth="2" />
    <path d="M8 25H26 M8 35H30 M8 43H23" stroke={p.ink2} strokeWidth="2" />
    <rect x="83" y="7" width="35" height="9" fill={p.signalSoft} />
    <path d="M89 11.5H112" stroke={p.signal} strokeWidth="2" />
    <path d="M49 24H97 M49 30H81" stroke={p.ink2} strokeWidth="2.5" />
    <rect x="48" y="41" width="70" height="14" fill={p.raised} stroke={p.lineStrong} />
    <path d="M54 48H63" stroke={p.ink3} strokeWidth="2" />
    <rect x="106" y="44" width="8" height="8" fill={p.ember} />
  </svg>
}

function StyleRow({ form, t }: Props) {
  const state = useSyncExternalStore(useCallback(fn => form.subscribe(fn), [form]), () => form.getSnapshot())
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const value = state.value
  if (state.status !== 'ready' || !value) return null
  async function write<K extends keyof Appearance>(field: K, next: Appearance[K]) {
    if (busy || !state.writable) return
    setBusy(true)
    try { setFailed(!await saveAppearance(form, field, next)) }
    catch { setFailed(true) }
    finally { setBusy(false) }
  }
  return <fieldset className="ov-appearance" disabled={!state.writable || busy} aria-label={t('skin')}>
    <div className="ov-skin-title">
      <span>{t('skin')}</span>
      {value.skin !== 'dsh' && <button type="button" onClick={() => void write('skin', 'dsh')}>{t('originalTheme')}</button>}
    </div>
    <div className="ov-swatches">
      {(['vulcan-auto', ...VULCAN_THEME_IDS] as const).map(id => <button key={id}
        type="button" data-ov-choice={id} aria-pressed={value.skin === id}
        onClick={() => void write('skin', id)}>
        <span aria-hidden="true">{id === 'vulcan-auto'
          ? <><Preview id="vulcan-light" /><Preview id="vulcan-dark" /></>
          : <Preview id={id} />}</span>
        {t(id)}
      </button>)}
    </div>
    <button type="button" role="switch" disabled={value.skin !== 'dsh'} aria-checked={value.skin !== 'dsh' || value.squareCorners}
      onClick={() => void write('squareCorners', !value.squareCorners)}>
      {t('squareCorners')}<span aria-hidden="true" />
    </button>
    {failed && <span role="alert">{t('skinFailed')}</span>}
  </fieldset>
}

function PluginDiscovery({ t, openPackage }: { t: Translate; openPackage(name: string): void }) {
  return <div className="ov-plugin-discovery">
    <p>{t('pluginIndexHint')}</p>
    <button type="button" onClick={() => openPackage('@deepseek-ai/dsh-experimental-plugin-market-bundle')}>
      {t('pluginIndexSettings')}
    </button>
  </div>
}

// DSH only renders its Installed tab alongside contributed tabs. Its tab ledger
// includes shadowed entries, so remove our setup entry when Discover is present.
// DSH 在有扩展页签时才显示「我的」。宿主会列出被覆盖的页签，原生「发现」就绪时要注销引导页。
function connectDiscovery(slots: AppearanceContext['slots'], form: Form<Appearance>, t: Translate) {
  const name = 'plugins.tab'
  let remove: (() => void) | undefined
  const sync = () => {
    const skin = form.getSnapshot().value?.skin
    if (!skin || skin === 'dsh' || slots.entriesOfSlot(name).some(entry => entry.options.id === 'discover')) {
      remove?.()
      remove = undefined
    } else {
      remove ??= slots.register<Parameters<typeof PluginDiscovery>[0], 'openPackage'>({
        name, id: 'openvulcan-discover', label: () => t('pluginDiscover'), inject: () => ({ t }),
      }, PluginDiscovery)
    }
  }
  const offTabs = slots.subscribe(name, sync)
  const offForm = form.subscribe(sync)
  sync()
  return () => { offTabs(); offForm(); remove?.() }
}

export function installAppearance(ctx: AppearanceContext, t: Translate, settingsPage: ReturnType<typeof settingsNavigation>) {
  const form = ctx.configForms.get<Appearance>(section)
  ctx.effect(() => {
    const sheet = document.createElement('style')
    sheet.textContent = [styles, bar, kit, settings, panels].join('\n')
    document.head.appendChild(sheet)
    return () => sheet.remove()
  }, 'OpenVulcan skin styles')
  ctx.effect(() => connectTheme(ctx, form, matchMedia('(prefers-color-scheme: dark)'), document.documentElement),
    'OpenVulcan theme preferences')
  const conversation = ctx.locale.bind('conversation')
  const sidebar = ctx.locale.bind('sidebar')
  ctx.slots.inject('plugins.tab', () => connectDiscovery(ctx.slots, form, t))
  const languageText = ctx.locale.bind('settings.locale')
  const fontText = ctx.locale.bind('settings.theme')
  const panelName = (id: string) => {
    const label = ctx.slots.entriesOfSlot('sidebar.panellist').find(entry => entry.options.id === id)?.options.label
    return typeof label === 'function' ? label() : label
  }
  const actions = 'conversation.session.header.actions'
  ctx.slots.inject(actions, () => ctx.slots.register<Parameters<typeof WorkspaceProject>[0], 'sessionId' | 'useTheme' | 'useWorkspaces'>({
    name: actions, id: 'openvulcan-project', order: -10,
    inject: () => ({ conversation }),
  }, WorkspaceProject))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register<Parameters<typeof WorkspaceBar>[0], 'usePanelInfo' | 'useTheme'>({
    name: 'shell.overlay', id: 'openvulcan-workspace-bar', order: 0,
    inject: () => ({
      form, t, sidebar, panelName, layout: ctx.layout, locale: ctx.locale, navigation: () => ctx.get('settingsNavigation'),
      theme: ctx.theme, languageText, fontText, settingsPage,
    }),
  }, WorkspaceBar))
  const name = 'settings.general.item'
  ctx.slots.inject(name, () => ctx.slots.register({
    name, id: 'openvulcan-appearance', order: 10.5, inject: () => ({ form, t }),
  }, StyleRow))
}
