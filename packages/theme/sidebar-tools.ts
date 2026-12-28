// DSH replaces the wordmark and the search input when folding the sidebar.
// Keep its controlled value, shortcuts and menu anchors on the original elements.
// DSH 折叠侧栏时会重新挂载标识和搜索框。保留原控件的输入状态、快捷键及菜单锚点。
export function connectSidebarTools(sidebar: HTMLElement, label: string) {
  const brand = '[data-window-drag] > button:has([data-slot="sidebar.brand.name"])'
  const search = '[data-sidebar-workspace-header] input'
  const controls = brand + ', ' + search
  let logo: HTMLButtonElement | undefined
  let restoreLogo: (() => void) | undefined
  let field: HTMLInputElement | undefined
  let restore: (() => void) | undefined

  function updateSearch() {
    const input = field
    const trigger = input?.previousElementSibling
    if (!input || !(trigger instanceof HTMLButtonElement) || !getComputedStyle(input).getPropertyValue('--ov-tool-size')) {
      restore?.()
      return
    }
    if (!restore) {
      const placeholder = input.placeholder
      // Expand before the first edit after Tab or Escape. A click during input
      // would let React restore the previous controlled value and lose that edit.
      // Tab 或 Escape 后在首次编辑前展开，避免受控输入在 input 期间回滚首字符。
      const reveal = () => { if (trigger.getAttribute('aria-expanded') === 'false') input.click() }
      input.addEventListener('beforeinput', reveal)
      trigger.tabIndex = -1
      input.setAttribute('aria-label', label)
      restore = () => {
        input.removeEventListener('beforeinput', reveal)
        trigger.removeAttribute('tabindex')
        input.tabIndex = trigger.getAttribute('aria-expanded') === 'true' ? 0 : -1
        if (input.placeholder === label) input.placeholder = placeholder
        input.removeAttribute('aria-label')
        restore = undefined
      }
    }
    if (input.tabIndex !== 0) input.tabIndex = 0
    if (input.placeholder !== label) input.placeholder = label
  }

  const size = new ResizeObserver(updateSearch)
  function sync() {
    if (!logo?.isConnected) {
      logo = sidebar.querySelector<HTMLButtonElement>(brand) ?? undefined
      if (logo) {
        const button = logo
        const { inert, disabled } = button
        button.inert = button.disabled = true
        restoreLogo = () => { button.inert = inert; button.disabled = disabled }
      }
    }
    if (!field?.isConnected) {
      restore?.()
      size.disconnect()
      field = sidebar.querySelector<HTMLInputElement>(search) ?? undefined
      if (field) size.observe(field)
    }
    updateSearch()
  }
  function changed(record: MutationRecord) {
    if (record.target === field) return true
    if (record.type !== 'childList' || (logo && field)) return false
    return Array.from(record.addedNodes).some(node =>
      node instanceof Element && (node.matches(controls) || node.querySelector(controls)))
  }
  const observer = new MutationObserver(records => {
    if ((field && !field.isConnected) || (logo && !logo.isConnected) || records.some(changed)) sync()
  })
  observer.observe(sidebar, { subtree: true, childList: true, attributeFilter: ['tabindex', 'placeholder'] })
  sync()
  return () => {
    observer.disconnect()
    size.disconnect()
    restore?.()
    restoreLogo?.()
  }
}
