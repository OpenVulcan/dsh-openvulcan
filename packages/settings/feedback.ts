import logo from '../openvulcan/icons/vulcan.png'
import { repository } from '../openvulcan/src/repository.ts'
import styles from './feedback.css'

// RC1 has no account-menu item slot. Match the portaled menu to its own
// launcher, and keep the original feedback button and its host handler.
// RC1 未提供账号菜单项插槽。只处理与账号按钮锚点一致的浮层，保留原生反馈事件。
export function installFeedback(label: () => string) {
  const sheet = document.createElement('style')
  sheet.textContent = styles
  document.head.appendChild(sheet)
  const attach = (menu: HTMLElement) => {
    if (!menu.matches('[role="menu"][data-anchor-side="top"]') || menu.querySelector('[data-ov-feedback]')) return
    const trigger = document.querySelector<HTMLButtonElement>('[data-slot="settings.launcher"] button[data-signed-out][aria-expanded="true"]')
    const anchor = trigger?.parentElement?.style.getPropertyValue('anchor-name')
    if (!trigger || !anchor || menu.style.getPropertyValue('position-anchor') !== anchor) return
    const native = Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]'))
      .find(item => item.textContent === label())
    if (!native || !native.parentElement) return
    const row = native.parentElement.cloneNode(true) as HTMLElement
    const button = row.querySelector('button')
    const icon = button?.querySelector('span[aria-hidden="true"]')
    if (!button || !icon) return
    const image = new Image(14, 14)
    image.src = logo
    image.alt = ''
    icon.replaceChildren(image)
    const tag = (name: string) => {
      const mark = document.createElement('span')
      mark.dataset.ovFeedback = name
      mark.textContent = name
      return mark
    }
    native.append(tag('DSH'))
    button.append(tag('OpenVulcan'))
    button.addEventListener('click', () => {
      trigger.click()
      trigger.focus({ preventScroll: true })
      window.open(repository + '/issues', '_blank', 'noopener,noreferrer')
    })
    row.dataset.ovFeedbackRow = ''
    native.parentElement.after(row)
  }
  const observer = new MutationObserver(records => {
    for (const record of records) record.addedNodes.forEach(child => { if (child instanceof HTMLElement) attach(child) })
  })
  observer.observe(document.body, { childList: true })
  document.querySelectorAll<HTMLElement>('body > [role="menu"]').forEach(attach)
  return () => {
    observer.disconnect()
    document.querySelectorAll('[data-ov-feedback-row], [data-ov-feedback="DSH"]').forEach(node => node.remove())
    sheet.remove()
  }
}
