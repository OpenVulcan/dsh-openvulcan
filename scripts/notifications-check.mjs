import assert from 'node:assert/strict'
import path from 'node:path'

// Only replace OS delivery. Route changes, messages, terminal events and the plugin run in DSH.
// 仅替换系统投递，实际在 DSH 内验证路由、发消息、结束事件和插件装载。
export async function checkNotifications({page, home, button, modelButton, settings, closeSettings}) {
  await button(page, 'Continue').click({ timeout: 35000 })
  await modelButton(page).waitFor({ timeout: 35000 })
  await page.evaluate(() => {
    window.notices = []
    window.Notification = class {
      static permission = 'default'
      static async requestPermission() { return this.permission = 'granted' }
      constructor(title, options) {
        this.options = options
        window.notices.push(this)
        queueMicrotask(() => this.onshow?.())
      }
      close() { this.closed = true }
    }
  })
  await settings(page)
  const nav = page.locator('[data-ov-settings] > nav')
  const panel = page.locator('[data-ov-notifications]')
  const open = () => button(nav, 'Notifications').click()
  const toggle = panel.getByRole('switch', { name: 'On this device' })
  await open()
  await toggle.waitFor()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await toggle.click()
  await panel.locator('[data-permission=granted]').waitFor()
  await button(panel, 'Send test').click()
  await panel.getByRole('status').waitFor()
  assert.equal(await page.evaluate(() => window.notices.length), 1)
  await page.evaluate(() => { window.Notification.permission = 'denied'; window.dispatchEvent(new Event('focus')) })
  await panel.locator('[data-permission=denied]').waitFor()
  assert(await button(panel, 'Send test').isDisabled())
  await page.evaluate(() => { window.Notification.permission = 'granted' })
  await button(panel, 'Check again').click()
  for (const skin of ['native', 'vulcan-light', 'vulcan-dark']) {
    if (skin !== 'native') {
      await button(nav, 'General').click()
      await page.locator('[data-ov-choice="' + skin + '"]').click()
      await page.locator('html[data-ov-skin="' + skin + '"]').waitFor()
      await open()
    }
    await panel.waitFor()
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    await page.screenshot({path: path.join(home, 'notifications-' + skin + '.png')})
  }
  await button(nav, 'Models').click()
  await button(page, 'Add provider').click()
  const dialog = page.locator('dialog.ov-modal')
  await dialog.locator('[data-add=custom]').click()
  await button(page, 'Add model').click()
  for (const [label, value] of [
    ['Provider ID', 'ov-fixture'], ['Display name', 'Native Fixture'],
    ['Base URL', 'https://native-fixture.invalid/v1'], ['API key', 'local-test-only'],
    ['Model ID 1', 'fixture/doc'], ['Display name 1', 'Native Doc'],
    ['Context window 1', '131072'], ['Max output tokens 1', '8192'],
  ]) await page.getByLabel(label, { exact: true }).filter({ visible: true }).fill(value)
  await button(dialog, 'Add provider').click()
  await page.locator('[data-brand=ov-fixture]').waitFor()
  await closeSettings(page)
  await modelButton(page).click()
  await page.getByRole('menuitemradio', { name: /Native Doc/ }).first().click()
  await page.keyboard.press('Escape')
  await button(page, /^Select model, current Native Doc/).waitFor()
  const send = async text => {
    await page.locator('[contenteditable=true]').first().fill(text)
    await button(page, 'Send message').click()
  }
  await send('Visible notification fixture')
  await page.getByText('Reply via original', {exact:true}).first().waitFor()
  assert.equal(await page.evaluate(() => window.notices.length), 1)
  await page.evaluate(() => { document.hasFocus = () => false })
  await send('Background notification fixture')
  await page.waitForFunction(() => window.notices.length === 2)
  assert.equal(await page.evaluate(() => window.notices[1].options.body), 'Reply completed')
  await settings(page)
  await open()
  await page.evaluate(() => window.notices[1].onclick())
  await panel.waitFor({state:'detached'})
  await page.getByText('Background notification fixture', {exact:true}).first().waitFor()
  await send('Fail notification fixture')
  await page.waitForFunction(() => window.notices.length === 3)
  assert.equal(await page.evaluate(() => window.notices[2].options.body), 'Reply failed')
  await settings(page)
  await open()
  await toggle.click()
  assert(await page.evaluate(() => window.notices.every(n => n.closed)))
  // Exercise platform layout and missing APIs without asking the test OS for permissions.
  // 模拟不同桌面布局和接口缺失，不向测试机申请通知权限。
  for (const platform of ['darwin', 'linux']) {
    await page.evaluate(platform => {
      document.documentElement.dataset.platform = platform
      if (platform === 'linux') window.Notification = undefined
      window.dispatchEvent(new Event('focus'))
    }, platform)
    if (platform === 'linux') {
      await panel.locator('[data-permission=unsupported]').waitFor()
      assert(await toggle.isDisabled())
    }
    await page.setViewportSize({width: 920, height: 680})
    assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth))
    await page.screenshot({ path: path.join(home, 'notifications-' + platform + '.png') })
  }
  await page.setViewportSize({width: 1260, height: 800})
  await closeSettings(page)
  const row = page.locator('[data-plugin-row$=":openvulcan-notifications"]')
  for (const enabled of [false, true]) {
    if (!await row.isVisible()) await button(page, 'Plugins').click()
    if (!await row.isVisible()) await page.locator('[data-plugin-scroll-list]').getByText(/OpenVulcan/i).first().click()
    await row.getByRole('switch', { checked: !enabled }).click()
    await row.getByRole('switch', { checked: enabled }).waitFor()
    await button(page.locator('[data-slot=sidebar]'), 'VulcanSkills').click()
    await button(nav, 'Notifications').waitFor({ state: enabled ? 'visible' : 'detached' })
    if (enabled) {
      await open()
      assert.equal(await toggle.getAttribute('aria-checked'), 'false')
    }
    await closeSettings(page)
  }
  console.log('Passed permissions, themes, visible suppression, completion, activation, failure, privacy and lifecycle')
}
