import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

export async function checkComponentIcons({ page, home, button, modelButton, closeSettings }) {
  const names = { usage: 'Usage statistics', archive: 'Archive management', notifications: 'Notifications', environment: 'Environment variables', skills: 'VulcanSkills', 'project-groups': 'Project groups' }
  const sidebar = page.locator('[data-slot=sidebar]')
  const nav = page.locator('[data-ov-settings] > nav')
  const row = id => page.locator('[data-plugin-row$=":openvulcan-' + id + '"]')
  const screenshot = (el, name) => el.screenshot({ path: path.join(home, name + '.png'), animations: 'disabled' })
  const outline = async item => {
    const svg = item.locator('svg[stroke="currentColor"][fill="none"]')
    await svg.waitFor()
    assert.equal(await item.locator('img').count(), 0)
    return svg.locator('path').getAttribute('d')
  }
  await button(page, 'Continue').click({ timeout: 35000 })
  await modelButton(page).waitFor({ timeout: 35000 })
  for (const skin of ['native', 'vulcan-light', 'vulcan-dark']) {
    if (skin !== 'native') {
      await button(sidebar, names.skills).click()
      await button(nav, 'General').click()
      await page.locator('[data-ov-choice="' + skin + '"]').click()
      await page.locator('html[data-ov-skin="' + skin + '"]').waitFor()
      await closeSettings(page)
    }
    const shortcuts = new Map()
    for (const id of ['environment', 'skills', 'usage']) shortcuts.set(id, await outline(button(sidebar, names[id])))
    assert.equal(await button(sidebar, names['project-groups']).count(), 0)
    await screenshot(sidebar.locator('nav:has([data-slot-factory="sidebar.panel.icon"])'), 'sidebar-' + skin)
    await button(sidebar, names.skills).click()
    await page.mouse.move(page.viewportSize().width - 1, 0)
    const icons = new Set()
    for (const label of ['General','Agent presets']) {
      assert.equal(await button(nav, label).locator('.ov-settings-mark').count(), 0)
    }
    for (const label of ['Models', ...Object.values(names)]) {
      const mark = button(nav,label).locator('.ov-settings-mark')
      await mark.waitFor()
      assert(await mark.evaluate(el=>getComputedStyle(el).backgroundImage.includes('image/svg+xml')))
      assert.equal(await mark.evaluate(el=>getComputedStyle(el).filter.includes('grayscale')), label!==names.skills)
    }
    await button(nav,names.usage).click()
    await page.locator('[data-ov-usage-page]').waitFor()
    assert(await button(nav,names.skills).locator('.ov-settings-mark').evaluate(el=>getComputedStyle(el).filter.includes('grayscale')))
    assert.equal(await button(nav,names.usage).locator('.ov-settings-mark').evaluate(el=>getComputedStyle(el).filter),'none')
    await button(nav,names.skills).click()
    for (const [id, label] of Object.entries(names)) {
      const d = await outline(button(nav, label))
      if (shortcuts.has(id)) assert.equal(shortcuts.get(id), d)
      icons.add(d)
    }
    assert.equal(icons.size, Object.keys(names).length)
    await page.getByRole('tooltip').waitFor({ state: 'hidden' })
    await screenshot(nav.locator('.ov-settings-links'), 'navigation-' + skin)
    await closeSettings(page)
    if (!await row('skills').isVisible()) await button(page, 'Plugins').click()
    if (!await row('skills').isVisible()) await page.getByText(/OpenVulcan/i).first().click()
    await row('skills').waitFor()
    const main = await row('models').locator('img').getAttribute('src')
    for (const id of Object.keys(names)) {
      const image = row(id).locator('img')
      const expected = 'data:image/png;base64,' + readFileSync('packages/openvulcan/icons/' + id + '.png', 'base64')
      assert.equal(await image.getAttribute('src') === expected, true, id + ' icon export')
      // Compare actual rendered pixels before and after simulating stale DSH metadata.
      // 模拟进程缓存的主包图标，确认热更新前后组件的实际显示一致。
      const before = await image.screenshot()
      await image.evaluate(async (el, src) => { el.src = src; await el.decode() }, main)
      assert((await image.screenshot()).equals(before), id + ' retained the wrong logo')
      await image.evaluate(async (el, src) => { el.src = src; await el.decode() }, expected)
    }
    await screenshot(row('skills').locator('..'), 'components-' + skin)
  }
}
