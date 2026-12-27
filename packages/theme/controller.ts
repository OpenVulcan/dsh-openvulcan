import { section } from '../core/catalog.ts'
import { appearanceDefaults, type Appearance, type Skin } from './options.ts'
import { isVulcanTheme, squareCornerTokens, THEMES, type ThemeDefinition } from './themes.ts'

type Off = () => void
type Snapshot = { preference: string; active: { id: string } }
export interface Form<T> {
  getSnapshot(): { status: 'loading' | 'ready' | 'unavailable'; writable: boolean; value?: T; base?: unknown }
  subscribe(fn: () => void): Off
  set<K extends keyof T>(field: K, value: T[K]): Promise<boolean>
  unset(field: keyof T): Promise<boolean>
}
export interface ThemeContext {
  theme: {
    getTheme(): Snapshot
    register(definition: ThemeDefinition): Off
    setTheme(id: string): void
    overrideTokens(source: string, tokens: ReturnType<typeof squareCornerTokens>): Off
  }
  configForms: { get<T>(id: string): Form<T> }
  on(event: 'theme/change', listener: (state: Snapshot) => void): Off
}

// Revert inherited fields with unset. Explicit defaults keep a dangling
// profile patch when Harness removes the plugin's bundle.
// 恢复继承值时清除覆盖，避免卸载后配置仍引用已移除的插件。
export function saveAppearance<K extends keyof Appearance>(form: Form<Appearance>, key: K, value: Appearance[K]) {
  const { base } = form.getSnapshot()
  const inherited = base && typeof base === 'object' && Object.hasOwn(base, key)
    ? Reflect.get(base, key) : appearanceDefaults[key]
  return value === inherited ? form.unset(key) : form.set(key, value)
}

export function selectedSkin(skin: Skin, dark: boolean) {
  if (skin === 'vulcan-auto') return dark ? 'vulcan-dark' : 'vulcan-light'
  return skin
}

export function connectTheme(ctx: ThemeContext, form: Form<Appearance>, media: MediaQueryList, root: HTMLElement) {
  const { theme } = ctx
  const native = ctx.configForms.get<{ preference: string }>('ui-theme')
  const registrations: Off[] = []
  let corners: Off | undefined
  let disposed = false
  let switching = false
  let nativeChoice: string | undefined
  let clearingSkin = false
  const select = (value: string) => {
    if (value === theme.getTheme().preference) return
    switching = true
    try { theme.setTheme(value) }
    finally { switching = false }
  }
  const mark = (active: string) => {
    if (isVulcanTheme(active)) root.dataset.ovSkin = active
    else delete root.dataset.ovSkin
  }
  const restore = () => {
    const preference = native.getSnapshot().value?.preference
    if (preference && isVulcanTheme(theme.getTheme().preference)) select(preference)
  }
  const apply = () => {
    const state = form.getSnapshot()
    if (disposed || state.status === 'loading' || nativeChoice || clearingSkin) return
    const choice = selectedSkin(state.value?.skin ?? appearanceDefaults.skin, media.matches)
    if (choice === 'dsh') restore()
    else select(choice)
    // A Vulcan palette always includes its geometry. The independent option
    // only applies to Harness skins, and must survive a round trip.
    // Vulcan 主题固定直角，不覆盖用户在原生主题下保存的选择。
    const square = choice !== 'dsh' || !!state.value?.squareCorners
    if (square && !corners) corners = theme.overrideTokens(section, squareCornerTokens())
    if (!square && corners) { corners(); corners = undefined }
    root.toggleAttribute('data-ov-square', square)
    const width = state.value?.readingWidth
    if (choice !== 'dsh' && width && width !== appearanceDefaults.readingWidth) root.dataset.ovReadingWidth = width
    else delete root.dataset.ovReadingWidth
    mark(theme.getTheme().active.id)
  }

  // setTheme publishes before Harness has saved ui-theme. Wait for its
  // accepted value before editing the plugin section in the same document.
  // 原生外观先通知界面再异步保存。等宿主确认偏好后再改同一份配置的插件区。
  const acceptNative = () => {
    if (disposed || !nativeChoice || native.getSnapshot().value?.preference !== nativeChoice) return
    nativeChoice = undefined
    clearingSkin = true
    void saveAppearance(form, 'skin', 'dsh').catch(() => false).finally(() => {
      clearingSkin = false
      apply()
    })
  }

  // A font edit also restores the host's built-in preference. Only a user
  // choosing the native appearance controls should relinquish a Vulcan skin.
  // 改字体时宿主也会恢复明暗偏好。只有用户选择原生外观时才退出皮肤。
  let previous = theme.getTheme().preference
  const changed = (snapshot: Snapshot) => {
    if (disposed) return
    mark(snapshot.active.id)
    const prior = previous
    previous = snapshot.preference
    if (switching || clearingSkin || (!nativeChoice && !isVulcanTheme(prior)) ||
      !['light', 'dark', 'system'].includes(snapshot.preference)) return
    const event = window.event
    if (event?.isTrusted && event.type === 'click' && event.target instanceof Element &&
      event.target.closest('[data-ov-settings-section=general] button[aria-pressed]:not([data-ov-choice])') &&
      form.getSnapshot().writable) {
      nativeChoice = snapshot.preference
      acceptNative()
    } else if (snapshot.preference !== nativeChoice) {
      nativeChoice = undefined
      queueMicrotask(apply)
    }
  }
  const dispose = () => {
    disposed = true
    media.removeEventListener('change', apply)
    corners?.()
    restore()
    for (const off of registrations.reverse()) off()
    delete root.dataset.ovSkin
    delete root.dataset.ovReadingWidth
    root.removeAttribute('data-ov-square')
  }
  try {
    for (const definition of THEMES) registrations.push(theme.register(definition))
    registrations.push(ctx.on('theme/change', changed))
    registrations.push(native.subscribe(acceptNative))
    registrations.push(form.subscribe(apply))
    media.addEventListener('change', apply)
    apply()
    return dispose
  } catch (error) {
    dispose()
    throw error
  }
}
