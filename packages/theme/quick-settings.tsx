import { Menu, Toast, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useLayoutEffect, useRef, useState } from 'react'
import type { Translate } from '../model-manager/locales.ts'
import type { AppearanceContext } from './appearance.tsx'
import captionIcons from './caption-icons.css'
import { saveAppearance, type Form } from './controller.ts'
import { readingWidths, skinChoices, type Appearance } from './options.ts'

export interface QuickProps {
  theme: AppearanceContext['theme']
  locale: AppearanceContext['locale']
  languageText(key: 'language.title'): string
  fontText(key: 'fontSize.text.title'): string
  useTheme<T>(read: (state: { fontSizes: { text: number } }) => T): T
  navigation(): ReturnType<AppearanceContext['get']>
  form: Form<Appearance>
  t: Translate
}

// DSH ui-theme's conversation text range. Code and terminal use separate roles.
// 对应 DSH ui-theme 的会话正文字号范围，代码和终端字号独立。
const textMin = 10
const textMax = 22
const textSizes = Array.from({ length: textMax - textMin + 1 }, (_, i) => textMin + i)

const icons = {
  theme: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 1.5-3.4l-.5-.6a2.4 2.4 0 0 1 1.8-4H18a3 3 0 0 0 3-3c0-4-4-7-9-7ZM7 11h.4M10 7.5h.4M15 7.5h.4',
  font: 'M5 6V4h14v2M12 4v16m-4 0h8',
  width: 'M2 12h20m-4-4 4 4-4 4M6 8l-4 4 4 4',
  language: 'M3 5h11M8 3v2m4 0c-1 5-4 9-9 11m2-8c1 3 3 5 6 7m1 6 5-12 5 12m-8-4h6',
  settings: 'M3 6h5m4 0h9M3 18h9m4 0h5M8 4h4v4H8zM12 16h4v4h-4z',
  models: 'm12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  app: 'M3 4h18v16H3zM3 9h18',
  check: 'm5 12 5 5L20 7',
}

function icon(id: keyof typeof icons) {
  return <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={icons[id]} /></svg>
}

// Anchor the portal on the shadow host. The native button remains the owner
// of the OS menu and its window commands, including keyboard activation.
// 弹层以宿主为锚点。原生按钮继续负责系统菜单和窗口命令，保留键盘操作。
function useCaption(desktop: boolean, open: boolean, setOpen: (open: boolean) => void) {
  const anchor = useRef<HTMLElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const forwarding = useRef(false)
  useLayoutEffect(() => {
    if (!desktop) return
    const style = document.createElement('style')
    style.textContent = captionIcons
    const toggle = (event: Event) => {
      if (forwarding.current || (event instanceof KeyboardEvent && event.key !== 'ArrowDown')) return
      if (event.target !== trigger.current) {
        setOpen(false)
        return
      }
      event.preventDefault()
      event.stopImmediatePropagation()
      setOpen(trigger.current?.getAttribute('aria-expanded') !== 'true')
    }
    function attach() {
      const host = document.querySelector<HTMLElement>('[data-windows-menu]')
      const menu = host?.shadowRoot
      const button = menu?.querySelector<HTMLButtonElement>('[role="menubar"] button:first-child')
      if (!host || !menu || !button) return
      anchor.current = host
      trigger.current = button
      menu.append(style)
      menu.addEventListener('click', toggle, true)
      menu.addEventListener('keydown', toggle, true)
      observer.disconnect()
    }
    const observer = new MutationObserver(attach)
    observer.observe(document.body, { childList: true })
    attach()
    return () => {
      observer.disconnect()
      style.remove()
      anchor.current?.shadowRoot?.removeEventListener('click', toggle, true)
      anchor.current?.shadowRoot?.removeEventListener('keydown', toggle, true)
      anchor.current = null
      trigger.current = null
    }
  }, [desktop, setOpen])
  useLayoutEffect(() => {
    const button = trigger.current
    if (!open || !button) return
    button.setAttribute('aria-expanded', 'true')
    return () => button.setAttribute('aria-expanded', 'false')
  }, [open])
  return {
    anchor,
    launch() {
      // Dispatch after React has released aria-expanded, which the preload checks.
      // 原生菜单以展开属性防重入，先等 React 关闭快捷菜单。
      requestAnimationFrame(() => {
        forwarding.current = true
        try { trigger.current?.click() }
        finally { forwarding.current = false }
      })
    },
  }
}

export function QuickSettings({ theme, locale, fontText, languageText, useTheme, navigation, form, t, desktop }: QuickProps & { desktop: boolean }) {
  const [open, setOpen] = useState(false)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const caption = useCaption(desktop, open, setOpen)
  const size = useTheme(state => state.fontSizes.text)
  const { active, locales } = locale.getSnapshot()
  const { value, writable } = form.getSnapshot()
  if (!value || value.skin === 'dsh') return null
  const { skin, readingWidth } = value
  const disabled = busy || !writable
  const row = (label: string, current: string) => <span className="ov-quick-row"><span>{label}</span><span>{current}</span></span>
  const option = (id: string, label: string, selected: boolean): MenuEntry =>
    ({ id, label, icon: selected ? icon('check') : null })
  const items: MenuEntry[] = [
    { id: 'theme', icon: icon('theme'), label: row(t('quickTheme'), t(skin)), disabled,
      submenu: [
        ...skinChoices.filter(id => id !== 'dsh').map(id => option(id, t(id), skin === id)),
        { type: 'separator', id: 'native' }, { id: 'dsh', label: t('originalTheme') },
      ] },
    { id: 'font', icon: icon('font'), label: row(fontText('fontSize.text.title'), size + ' px'),
      submenu: textSizes.map(px => option('size-' + px, px + ' px', size === px)) },
    { id: 'width', icon: icon('width'), label: row(t('readingWidth'), t(`width-${readingWidth}`)), disabled,
      submenu: readingWidths.map(id => option('width-' + id, t(`width-${id}`), id === readingWidth)) },
    { id: 'language', icon: icon('language'), label: row(languageText('language.title'), locales.find(item => item.id === active)?.label ?? active),
      submenu: locales.map(({ id, label }) => option('language-' + id, label, id === active)) },
    { id: 'links', type: 'separator' },
    { id: 'general', icon: icon('settings'), label: t('settingsTitle'), disabled: !navigation() },
    { id: 'models', icon: icon('models'), label: t('openModels'), disabled: !navigation() },
  ]
  if (desktop) items.push({ id: 'app', icon: icon('app'), label: t('appGroup') })
  async function select(id: string) {
    setOpen(false)
    try {
      if (id === 'app') return caption.launch()
      if (id === 'general' || id === 'models') return navigation()?.open({ section: id })
      const language = locales.find(item => 'language-' + item.id === id)
      if (language) return locale.setLocale(language.id)
      const px = textSizes.find(size => 'size-' + size === id)
      if (px) return theme.setFontSize('text', px)
      if (disabled) return
      const nextSkin = skinChoices.find(choice => choice === id)
      const width = readingWidths.find(choice => 'width-' + choice === id)
      setBusy(true)
      if (nextSkin && nextSkin !== skin) setFailed(!await saveAppearance(form, 'skin', nextSkin))
      if (width && width !== readingWidth) setFailed(!await saveAppearance(form, 'readingWidth', width))
    } catch { setFailed(true) }
    finally { setBusy(false) }
  }
  return <>
    <Menu portal dense align="end" listClassName="ov-bar-popup ov-quick-popup" open={open} onClose={() => setOpen(false)}
      items={items} onSelect={select} anchorRef={desktop ? caption.anchor : undefined}
      anchor={desktop ? null : <button type="button" aria-haspopup="menu" aria-expanded={open}
        data-ov-command="app" aria-label={t('appGroup')} title={t('appGroup')}
        onClick={() => setOpen(!open)}>{t('appGroup')}</button>} />
    {failed && <Toast text={t('skinFailed')} onDone={() => setFailed(false)} />}
  </>
}
