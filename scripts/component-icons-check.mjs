import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'

export async function checkComponentIcons({ page, home, button, modelButton, closeSettings }) {
  const names = { collaboration: 'Bots', memory: 'Memory', detection: 'Model fingerprint detection', usage: 'Usage statistics', optimization: 'Session optimization', archive: 'Archive management', notifications: 'Notifications', environment: 'Environment variables', skills: 'VulcanSkills', 'project-groups': 'Project groups' }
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
    await sidebar.locator('[data-memory=bots-open]').waitFor()
    assert.equal(await button(sidebar,names.collaboration).count(),1)
    const shortcuts = new Map()
    for (const id of ['environment', 'skills', 'usage']) shortcuts.set(id, await outline(button(sidebar, names[id])))
    assert.equal(await button(sidebar, names['project-groups']).count(), 0)
    await screenshot(sidebar.locator('nav:has([data-slot-factory="sidebar.panel.icon"])'), 'sidebar-' + skin)
    await button(sidebar, names.skills).click()
    await page.mouse.move(page.viewportSize().width - 1, 0)
    const icons = new Set()
    for (const label of ['General', /^(Agent presets|Session modes)$/]) {
      await button(nav, label).waitFor()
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
    const panel = page.locator('[data-ov-detection-page]')
    // Hold only the account read. The settings and actual remaining work must already be visible.
    // 只延迟账号读取，此时应当可以操作设置，并看到实际还在等待的步骤。
    let reads = 0
    let resume
    const held = new Promise(resolve => { resume = resolve })
    const accounts = async route => {
      if (route.request().postDataJSON()?.routesOnly) {
        reads++
        await held
      }
      await route.continue()
    }
    const pattern = '**/api/openvulcan/accounts'
    await page.route(pattern, accounts)
    await button(nav, names.detection).click()
    await panel.locator('.ov-fp-panel').waitFor()
    if (skin === 'native') {
      try {
        await panel.locator('.ov-fp-directory progress[value="2"]').waitFor()
        await panel.locator('.ov-fp-cache [data-present]').waitFor()
        assert(await panel.locator('select').first().isEnabled())
        assert.equal(await panel.locator('[data-waiting=true]').count(), 1)
        await screenshot(panel, 'detection-preparing')
      } finally { resume() }
    } else resume()
    await panel.locator('.ov-fp-models input').first().waitFor()
    if (skin === 'native') {
      await button(nav, names.skills).click()
      await panel.waitFor({ state: 'detached' })
      await button(nav, names.detection).click()
      await panel.locator('.ov-fp-models input').first().waitFor()
      assert.equal(reads, 1)
      await button(panel, 'Refresh').click()
      await panel.locator('button:disabled').filter({ hasText: 'Refresh' }).waitFor({ state: 'hidden' })
      await panel.locator('.ov-fp-models input').first().waitFor()
      assert.equal(reads, 2)
    }
    await page.unroute(pattern, accounts)
    await screenshot(panel, 'detection-' + skin)
    if (skin === 'native') {
      // Verify the installed host route without authorizing an inference request.
      // 在真实安装的宿主中检查确认门槛，随后用模拟响应验证界面。
      const rejected = await page.evaluate(async () => {
        const response = await fetch('/api/openvulcan/model-detection', {
          method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'start', confirmed: false, provider: 'fixture', model: 'fixture',
            settings: { count: 1, source: 'auto', timeout: 60 } }),
        })
        return response.status
      })
      assert.equal(rejected, 400)
      const requests = []
      let waiting = true
      await page.route('**/api/openvulcan/model-detection', async route => {
        const data = route.request().postDataJSON()
        if (data.action === 'cache') return route.continue()
        if (data.action === 'start') requests.push(data)
        const samples = [294, 301, 302].map((expected, i) => ({
          state: waiting ? 'streaming' : 'done', expected, received: waiting ? 72 + i * 45 : expected,
          offsetMs: 35, firstMs: 860, estimated: 213 + i * 125,
          ...(!waiting && { elapsedMs: 22500 + 3200 * i,
            usage: { inputTokens: 50, outputTokens: 900, cacheReadTokens: 70, cacheWriteTokens: 10, totalTokens: 1030 } }),
        }))
        await route.fulfill({ json: data.action === 'start' ? { id: 'fixture' } : waiting
          ? { phase: 'sampling', completed: 0, samples, elapsedMs: 8500 } : {
          phase: 'done', completed: 3, samples, elapsedMs: 28980, result: { decision: 'scored', used: 3, replay: false, confidence: 0.92,
            candidates: [{ id: 'sample', name: 'Sample model', score: 3.695, probability: 0.92 },
              { id: 'alternative', name: 'Second candidate', score: 2.316, probability: 0.08 }] },
        } })
      })
      const checks = panel.locator('.ov-fp-models input')
      await checks.first().check()
      await checks.nth(1).check()
      await button(panel, 'Test selected').click()
      const dialog = page.locator('dialog.ov-fp-dialog')
      await dialog.locator('.ov-fp-warning').waitFor()
      assert((await dialog.innerText()).includes('2 × 3 = 6'))
      assert.equal(requests.length, 0)
      await screenshot(dialog, 'detection-confirm')
      await button(dialog, 'Start test').click()
      await dialog.locator('[data-state=streaming]').nth(2).waitFor()
      assert.equal(await dialog.locator('progress').count(), 3)
      assert((await dialog.innerText()).includes('≈213'))
      await screenshot(dialog, 'detection-streaming')
      waiting = false
      await dialog.locator('[data-state=done]').nth(5).waitFor()
      assert.equal(await dialog.locator('.ov-fp-rank').count(), 4)
      assert.equal(await dialog.locator('.ov-fp-totals dd').nth(1).textContent(), '6,180')
      assert((await dialog.innerText()).includes('3.695'))
      assert.equal(requests.length, 2)
      assert.equal(new Set(requests.map(r => r.model)).size, 2)
      assert(requests.every(r => r.confirmed && r.provider === requests[0].provider))
      assert((await dialog.innerText()).includes('92.0%'))
      await screenshot(dialog, 'detection-result')
      await button(dialog.locator('footer'), 'Close').click()
    }
    if (skin === 'native') await page.evaluate(() => sessionStorage.setItem('openvulcan-models/panel', 'detection'))
    await button(nav, 'Models').click()
    const models = page.locator('.ov-models')
    await models.locator('.ov-fp-test').first().waitFor()
    assert.equal(await button(models, names.detection).count(), 0)
    assert.equal(await models.locator('.ov-fp-panel').count(), 0)
    await screenshot(models, 'detection-library-' + skin)
    await models.locator('.ov-fp-test').first().click()
    const confirm = page.locator('dialog.ov-fp-dialog')
    await confirm.locator('.ov-fp-warning').waitFor()
    await screenshot(confirm, 'detection-row-' + skin)
    if (skin === 'native') await button(confirm, 'Cancel').click()
    else {
      await button(confirm, 'Start test').click()
      await confirm.locator('.ov-fp-rank').first().waitFor()
      assert.equal(await confirm.locator('.ov-fp-totals dd').first().textContent(), '29.0s')
      await screenshot(confirm, 'detection-report-' + skin)
      await button(confirm.locator('footer'), 'Close').click()
    }
    const rows = models.locator('.ov-row:has(.ov-fp-test) input.vk-check')
    await rows.first().check()
    await rows.nth(1).check()
    await button(models, 'Test selected').click()
    await confirm.locator('.ov-fp-warning').waitFor()
    assert.equal(await confirm.locator('.ov-fp-tags span').count(), 2)
    await button(confirm, 'Cancel').click()
    await closeSettings(page)
    if (!await row('skills').isVisible()) await button(page, 'Plugins').click()
    if (!await row('skills').isVisible()) await page.locator('[data-plugin-scroll-list]').getByText(/OpenVulcan/i).first().click()
    await row('skills').waitFor()
    const main = await row('models').locator('img').getAttribute('src')
    for (const id of Object.keys(names)) {
      const image = row(id).locator('img')
      const ext = ['collaboration', 'memory'].includes(id) ? 'svg' : 'png'
      const expected = 'data:image/' + (ext==='svg'?'svg+xml':ext) + ';base64,' + readFileSync('packages/openvulcan/icons/' + id + '.' + ext, 'base64')
      assert.equal(await image.getAttribute('src') === expected, true, id + ' icon export')
      // Compare actual rendered pixels before and after simulating stale DSH metadata.
      // 模拟进程缓存的主包图标，确认热更新前后组件的实际显示一致。
      const before = await image.screenshot()
      await image.evaluate(async (el, src) => { el.src = src; await el.decode() }, main)
      assert((await image.screenshot()).equals(before), id + ' retained the wrong logo')
      await image.evaluate(async (el, src) => { el.src = src; await el.decode() }, expected)
    }
    await screenshot(row('skills').locator('..'), 'components-' + skin)
    await row('detection').evaluate(el => el.scrollIntoView({ block: 'center' }))
    await screenshot(row('detection'), 'component-detection-' + skin)
    if (skin === 'vulcan-dark') {
      await row('collaboration').locator('[role=switch][aria-checked=true]').click()
      await row('collaboration').locator('[role=switch][aria-checked=false]').waitFor()
      await sidebar.locator('[data-memory=bots-open]').waitFor({state:'detached'})
      await row('detection').locator('[role=switch][aria-checked=true]').click()
      await row('detection').locator('[role=switch][aria-checked=false]').waitFor()
      await button(sidebar, names.skills).click()
      await button(nav, names.detection).waitFor({ state: 'detached' })
      assert.equal(await button(nav, names.collaboration).count(),0)
      await button(nav, 'Models').click()
      await models.locator('.ov-catalog-rows').first().waitFor()
      assert.equal(await button(models, names.detection).count(), 0)
      assert.equal(await models.locator('.ov-fp-test').count(), 0)
      await closeSettings(page)
    }
  }
}
