import { FishLogo, Menu, Toast, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { Update, WatchUpdates } from '../openvulcan/src/updates.ts'
import { settingsPanelId, type SettingsContext, type settingsNavigation } from '../settings/navigation.ts'
import { ModelsIcon } from '../settings/page.tsx'
import { release, repository } from '../openvulcan/src/repository.ts'
import { isVulcanTheme } from './themes.ts'
import { QuickSettings, type QuickProps } from './quick-settings.tsx'
import { connectSidebarTools } from './sidebar-tools.ts'
import type { Translate } from '../model-manager/locales.ts'
import type { AppearanceContext } from './appearance.tsx'

interface Props extends QuickProps {
  layout: AppearanceContext['layout']
  settingsPage: Pick<ReturnType<typeof settingsNavigation>, 'subscribe' | 'current'>
  panelName(id: string): string | undefined
  sidebar(key: 'toggle.open' | 'toggle.collapse'): string
  usePanelInfo<T>(read: (info: { activePanelId: string | null }) => T): T
}

// A host menu can move focus into a portal. Remember the selection, never the
// editor's contents, and restore it only for an explicit editing command.
// 菜单可能把焦点移入弹层。只记录选区，不读取输入内容，执行编辑操作时才还原。
function editTarget(element: Element | null) {
  const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ? element : null
  const start = field?.selectionStart
  const end = field?.selectionEnd
  const editor = field ?? (element instanceof HTMLElement && element.isContentEditable ? element : null)
  const selection = document.getSelection()
  const range = !field && selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : null
  const selected = field ? start !== end : !!range && !range.collapsed
  const writable = field ? !field.readOnly && !field.disabled : !!editor
  const exportable = selected && field?.type !== 'password'
  return {
    writable, selected, exportable,
    async run(command: string) {
      if ((editor && !editor.isConnected) || (range && !range.commonAncestorContainer.isConnected)) return false
      editor?.focus({ preventScroll: true })
      if (field && start != null && end != null) field.setSelectionRange(start, end)
      if (selection && range) {
        selection.removeAllRanges()
        selection.addRange(range)
      }
      // The browser disallows scripted paste. Use a user-initiated clipboard read
      // and an editor transaction so input listeners and undo history stay intact.
      // 浏览器限制脚本粘贴。用户点击后读取剪贴板，通过编辑命令保留输入事件与撤销记录。
      if (command === 'paste') {
        const text = await navigator.clipboard.readText()
        return document.activeElement === editor && (!text || document.execCommand('insertText', false, text))
      }
      return document.execCommand(command)
    },
  }
}

function editItems(t: Translate, target: ReturnType<typeof editTarget>): MenuEntry[] {
  const { selected, writable, exportable } = target
  return [
    { id: 'undo', label: t('menuUndo'), disabled: !writable || !document.queryCommandEnabled('undo') },
    { id: 'redo', label: t('menuRedo'), disabled: !writable || !document.queryCommandEnabled('redo') },
    { id: 'clipboard', type: 'separator' },
    { id: 'cut', label: t('menuCut'), disabled: !writable || !exportable },
    { id: 'copy', label: t('menuCopy'), disabled: !exportable },
    { id: 'paste', label: t('menuPaste'), disabled: !writable || !navigator.clipboard?.readText },
    { id: 'delete', label: t('menuDelete'), disabled: !writable || !selected },
    { id: 'selection', type: 'separator' },
    { id: 'selectAll', label: t('menuSelectAll') },
  ]
}

function WebEdit({ t }: Pick<Props, 't'>) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const target = useRef<ReturnType<typeof editTarget> | null>(null)
  const [items, setItems] = useState<MenuEntry[]>([])
  const close = () => { target.current = null; setOpen(false) }
  const execute = async (command: string) => {
    const selection = target.current
    close()
    try { setFailed(!await selection?.run(command)) }
    catch { setFailed(true) }
  }
  const remember = (el: Element | null) => {
    target.current = editTarget(el)
    setItems(editItems(t, target.current))
  }
  return <>
    <Menu portal compact align="end" listClassName="ov-bar-popup" open={open} onClose={close} onSelect={execute} items={items}
      anchor={<button type="button" aria-haspopup="menu" aria-expanded={open}
        data-ov-command="edit" aria-label={t('menuEdit')} title={t('menuEdit')}
        onMouseDown={event => event.preventDefault()}
        onFocus={event => remember(event.relatedTarget instanceof Element ? event.relatedTarget : null)}
        onClick={event => {
          if (document.activeElement !== event.currentTarget) remember(document.activeElement)
          setOpen(!open)
        }}>{t('menuEdit')}</button>} />
    {failed && <Toast text={t('editFailed')} onDone={() => setFailed(false)} />}
  </>
}

interface ProjectProps {
  conversation(key: 'workspace.defaultName'): string
  sessionId: string
  useTheme<T>(read: (state: { active: { id: string } }) => T): T
  useWorkspaces<T>(read: (state: { items: readonly { title: string; sessionIds: readonly string[] }[] }) => T): T
}

export function WorkspaceProject({ conversation, sessionId, useTheme, useWorkspaces }: ProjectProps) {
  const active = useTheme(state => isVulcanTheme(state.active.id))
  const title = useWorkspaces(state => state.items.find(item => item.sessionIds.includes(sessionId))?.title)
  if (!active || !title) return null
  const name = title === 'default-workspace' ? conversation('workspace.defaultName') : title
  return <span data-ov-project="" title={name}>
    <svg width="15" height="15" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
      <path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    </svg>
    <span>{name}</span><span aria-hidden="true">/</span>
  </span>
}

export function WorkspaceBar(props: Props) {
  const { form, t, locale, navigation, layout, usePanelInfo, sidebar, panelName } = props
  const revision = useSyncExternalStore(useCallback(fn => locale.subscribe(fn), [locale]), () => locale.getSnapshot().revision)
  const state = useSyncExternalStore(useCallback(fn => form.subscribe(fn), [form]), () => form.getSnapshot())
  const root = document.documentElement
  const enabled = !!state.value && state.value.skin !== 'dsh'
  const mac = root.dataset.platform === 'darwin'
  const desktop = root.hasAttribute('data-windows-titlebar')
  const active = usePanelInfo(info => info.activePanelId)
  const settings = active === settingsPanelId
  const section = useSyncExternalStore(props.settingsPage.subscribe, props.settingsPage.current)
  const panel = settings ? 'settings' : active === 'plugins' || active === 'schedules' || active === 'forge-review' ? active : undefined
  const [folded, setFolded] = useState<string>()
  const collapsed = !!panel && folded === panel
  const toggle = sidebar(collapsed ? 'toggle.open' : 'toggle.collapse')
  const bar = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    // Follow the host's resizable grid track, including its collapsed width.
    // 跟随宿主的侧栏宽度和折叠状态，避免在插件里再存一份布局设置。
    const frame = bar.current?.closest('[data-shell-overlay]')?.parentElement
    const sidebar = frame?.querySelector(':scope > div > [data-slot="sidebar"]')?.parentElement
    if (!frame || !sidebar) return
    const disconnect = connectSidebarTools(sidebar, t('searchProjects'))
    const measure = () => frame.style.setProperty('--ov-sidebar-width', sidebar.getBoundingClientRect().width + 'px')
    const observer = new ResizeObserver(measure)
    observer.observe(sidebar)
    measure()
    return () => { disconnect(); observer.disconnect(); frame.style.removeProperty('--ov-sidebar-width') }
  }, [enabled, revision, t])
  useLayoutEffect(() => {
    if (panel !== 'plugins' || collapsed) return
    const frame = bar.current?.closest('[data-shell-overlay]')?.parentElement
    const main = frame?.querySelector('[data-global-panel]')
    if (!frame || !main) return
    // DSH writes the resized directory width on its Installed tab, which
    // remounts on tab changes. 只跟随「我的」页签的宽度，不写回宿主布局。
    const sync = () => {
      const workspace = main.querySelector('[data-plugin-scroll-list]')?.closest<HTMLElement>('[data-plugin-body] > div')
      if (workspace) frame.style.setProperty('--ov-plugin-width', workspace.style.getPropertyValue('--mine-sidebar-width'))
    }
    const observer = new MutationObserver(sync)
    observer.observe(main, { subtree: true, childList: true, attributeFilter: ['style'] })
    sync()
    return () => { observer.disconnect(); frame.style.removeProperty('--ov-plugin-width') }
  }, [enabled, panel, collapsed])
  if (!enabled) return null
  return <header ref={bar} data-ov-workspace-bar="" data-ov-panel={panel} data-ov-folded={collapsed || undefined}>
    <div data-ov-rail="">
      <button type="button" aria-label={t('returnToChat')} title={t('returnToChat')}
        aria-current={active === null ? 'page' : undefined} onClick={() => layout.selectPanel(null)}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
          <path d="M5 14H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v1M9 8h11a2 2 0 0 1 2 2v11l-5-3H9a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z" />
        </svg>
      </button>
      <button type="button" data-ov-models-shortcut="" aria-label={t('openModels')} title={t('openModels')}
        aria-current={settings && section === 'models' ? 'page' : undefined}
        disabled={!navigation()} onClick={() => { setFolded(undefined); navigation()?.open({ section: 'models' }) }}>
        <ModelsIcon size={18} />
      </button>
      <button type="button" aria-label={t('settingsTitle')} title={t('settingsTitle')} aria-current={settings && section !== 'models' ? 'page' : undefined}
        disabled={!navigation()} onClick={() => navigation()?.open({ section: 'general' })}>
        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
          <circle cx="12" cy="12" r="3.25" />
          <path d="m10 2-.6 2.7-2 .9-2.6-.8-2 3.4L5 10v4l-2.2 1.8 2 3.4 2.6-.8 2 .9L10 22h4l.6-2.7 2-.9 2.6.8 2-3.4L19 14v-4l2.2-1.8-2-3.4-2.6.8-2-.9L14 2Z" />
        </svg>
      </button>
    </div>
    {!collapsed && <span data-ov-panel-brand="" role="img" aria-label="OpenVulcan · DeepSeek Harness">
      <span data-ov-wordmark="">Open<strong>Vulcan</strong></span>
      <span data-ov-host-brand=""><FishLogo size={19} />DSH</span>
    </span>}
    {panel && <div data-ov-panel-heading="">
      <button type="button" title={toggle} aria-label={toggle} aria-expanded={!collapsed}
        onClick={() => setFolded(collapsed ? undefined : panel)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" /><path d="M9 4v16" />
        </svg>
      </button>
      {!settings && <h1>{panelName(panel)}</h1>}
    </div>}
    {desktop ? <QuickSettings {...props} desktop key={revision} /> : <div data-ov-web-menu="" key={revision}>
      <QuickSettings {...props} desktop={false} />
      {!mac && <WebEdit t={t} />}
    </div>}
  </header>
}

export function WorkspaceStatus({ useTheme, watch, t, locale }: Pick<ProjectProps, 'useTheme'> &
  { watch: WatchUpdates; t: Translate; locale: SettingsContext['locale'] }) {
  const enabled = useTheme(state => isVulcanTheme(state.active.id))
  useSyncExternalStore(useCallback(fn => locale.subscribe(fn), [locale]), () => locale.getSnapshot().revision)
  const [update, setUpdate] = useState<Update>()
  useEffect(() => watch(setUpdate), [watch])
  const releaseGroup = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const target = releaseGroup.current
    const frame = target?.closest('[data-shell-bottom]')?.parentElement
    if (!target || !frame) return
    const measure = () => frame.style.setProperty('--ov-repo-width', target.getBoundingClientRect().width + 'px')
    const observer = new ResizeObserver(measure)
    observer.observe(target)
    measure()
    return () => { observer.disconnect(); frame.style.removeProperty('--ov-repo-width') }
  }, [enabled])
  const label = update && t('pluginUpdate').replace('{version}', update.version)
  const action = update && <button type="button" data-ov-update="" onClick={update.open}
    title={'OpenVulcan · ' + label} aria-label={'OpenVulcan · ' + label}>
    <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4" />
    </svg>
    <span>{!enabled && 'OpenVulcan · '}{label}</span>
  </button>
  if (!enabled) return action ? <div data-ov-native-update="">{action}</div> : null
  return <footer data-ov-status="">
    <span data-ov-release="" ref={releaseGroup}>
      {action}
      <a href={repository} target="_blank" rel="noopener noreferrer" title={repository}>
        <svg width="14" height="14" aria-hidden="true" viewBox="0 0 16 16" fill="currentColor">
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82A7.65 7.65 0 0 1 8 3.87c.68 0 1.36.09 2 .26 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
        </svg>
        {release}
      </a>
    </span>
  </footer>
}
