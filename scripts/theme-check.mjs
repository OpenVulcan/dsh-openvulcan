import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const controls = page => page.locator('.ov-appearance:enabled')
const active = (page, id) => page.locator('html[data-ov-skin="vulcan-' + id + '"]')

function hostTokens(host) {
  const dir = path.join(host, 'node_modules/@deepseek-ai/dsh-client-ui-theme/src/styles')
  const names = new Set()
  for (const file of readdirSync(dir, { recursive: true })) {
    if (!file.endsWith('.css')) continue
    const source = readFileSync(path.join(dir, file), 'utf8')
    for (const [, key] of source.matchAll(/(--dsw-(?:(?:alias|specific|shadow|linear|radius)-[\w-]+|menu-surface-fill))\s*:/g)) names.add(key)
  }
  assert(names.size > 0, 'No host theme tokens found')
  return [...names].sort()
}

// Render the host StateDot ring at button and install-dialog sizes. Only
// the track and arcs should be round; the adjacent control still follows the theme.
// 按两种实际尺寸检查底圈和圆弧，旁边的普通控件仍应遵循主题的直角设置。
async function checkLoadingRings(page, host) {
  const css = readFileSync(path.join(host, 'node_modules/@deepseek-ai/dsh-client-ui-primitives/src/client/StateDot.module.css'), 'utf8')
  const result = await page.evaluate(css => {
    const fixture = document.createElement('div')
    fixture.className = 'ov-check-rings'
    fixture.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none'
    fixture.innerHTML = `<style>@scope (.ov-check-rings) { ` + css + `
      .upload_spinner, [data-dsh-boot-spinner], [data-dsh-boot-spinner]::after, .ov-fp-working::before {
        content: ""; border-radius: 50%;
      }
    }</style>
    <button style="border-radius:8px"></button>
    <span aria-hidden="true"><span class="upload_spinner"></span></span>
    <div data-dsh-boot-spinner></div><span class="ov-fp-working"></span>`
    for (const size of [14, 28]) {
      const loader = document.createElement('span')
      loader.className = 'spinner'
      loader.setAttribute('aria-hidden', 'true')
      loader.dataset.state = 'ongoing'
      loader.style.cssText = `width:${size}px;height:${size}px;--dsh-state-dot-stroke:${size / 12}px;--dsh-state-dot-inset:${size / 16}px`
      loader.innerHTML = `<span class="spinnerTrack"></span><span class="spinnerRotor">
        <span class="spinnerClip" data-side="left"><span class="spinnerArc"></span></span>
        <span class="spinnerClip" data-side="right"><span class="spinnerArc"></span></span></span>`
      fixture.append(loader)
    }
    document.body.append(fixture)
    try {
      const radius = (el, pseudo) => getComputedStyle(el, pseudo).borderTopLeftRadius
      const rings = [...fixture.querySelectorAll('.spinnerTrack,.spinnerArc,.upload_spinner,[data-dsh-boot-spinner]')].map(el => radius(el))
      rings.push(radius(fixture.querySelector('[data-dsh-boot-spinner]'), '::after'), radius(fixture.querySelector('.ov-fp-working'), '::before'))
      return { rings, control: radius(fixture.querySelector('button')), square: document.documentElement.hasAttribute('data-ov-square') }
    } finally { fixture.remove() }
  }, css)
  assert.equal(result.control, result.square ? '0px' : '8px')
  assert.deepEqual(result.rings, Array(10).fill('50%'), 'Loader tracks, rotating arcs and pseudo-elements must stay round')
}

async function checkBrand(page, control) {
  const brand = page.locator('[data-ov-panel-brand]')
  await brand.waitFor()
  await page.waitForFunction(() => !document.querySelector('[data-sidebar-animating]'))
  const area = await brand.boundingBox()
  const edge = await control.boundingBox()
  assert(area.x + area.width <= edge.x && area.y === 0)
  assert(await brand.evaluate(el => {
    const mac = document.documentElement.dataset.platform === 'darwin'
    const windowed = !document.documentElement.hasAttribute('data-fullscreen')
    const mark = getComputedStyle(el, '::before').backgroundImage
    const host = el.querySelector('[data-ov-host-brand]')
    const box = el.getBoundingClientRect()
    return (!mac || (mark !== 'none' && (!windowed || box.left >= 88))) &&
      getComputedStyle(el).pointerEvents === 'none' && el.scrollWidth <= el.clientWidth &&
      host.querySelector('svg') && host.clientWidth > 0 && host.getBoundingClientRect().right <= box.right
  }), 'Brand should clear the window controls, fit both marks and remain inert')
}

async function checkPluginTabs(page) {
  const panel = page.locator('[data-plugin-body]')
  const bar = panel.locator('[data-plugin-bar]')
  const list = panel.locator('nav:has([data-plugin-scroll-list])')
  await list.waitFor()
  const directory = await list.boundingBox()
  const head = await bar.boundingBox()
  assert(directory.y === head.y && directory.x + directory.width <= head.x)
  assert.equal(directory.height, (await panel.boundingBox()).height)
  await checkBrand(page, page.locator('[data-ov-panel-heading] button'))
  const discover = bar.locator('[role="tab"][id$="-discover"]')
  await discover.waitFor()
  assert.equal(await discover.count(), 1)
  const initial = await discover.boundingBox()
  assert(initial.x >= head.x && initial.x + initial.width <= (await bar.locator('[data-plugin-toolbar]').boundingBox()).x)
  await discover.click()
  await panel.locator('.ov-plugin-discovery, [data-plugin-tab="discover"]').waitFor()
  assert.equal((await bar.boundingBox()).x, head.x)
  const setup = panel.locator('.ov-plugin-discovery button')
  if (await setup.isVisible()) {
    await setup.click()
    await panel.locator('[data-plugin-package="@deepseek-ai/dsh-experimental-plugin-market-bundle"] [aria-current="page"]').waitFor()
  } else {
    await bar.locator('[role="tab"][id$="-installed"]').click()
  }
  await list.waitFor()
}

async function checkSidebarTools(page) {
  const sidebar = page.locator('[data-slot="sidebar"]')
  const logo = sidebar.locator('[data-window-drag] > button:has([data-slot="sidebar.brand.name"])')
  assert(await logo.evaluate(el => el.disabled && el.inert))
  assert.equal(await logo.isVisible(), false)
  await checkBrand(page, page.locator('[data-sidebar-toggle]'))
  const header = sidebar.locator('[data-sidebar-workspace-header]')
  const search = header.locator('input')
  const options = button(header, 'View options')
  const add = button(header, 'Add workspace')
  const session = sidebar.locator('[data-slot="sidebar.session.action"] > button, [data-slot="sidebar.session.action"] .ov-native-new button')
  const positions = () => Promise.all([session, options, add, header].map(el => el.boundingBox()))
  const initial = await positions()
  const [start, view, project, field] = initial
  const gap = view.x - start.x - start.width
  assert(gap > 0 && gap === project.x - view.x - view.width, 'Sidebar buttons must have equal, separate hit areas')
  assert(start.y === view.y && view.y === project.y && start.height === view.height && view.height === project.height)
  assert(field.x === start.x && field.x + field.width === project.x + project.width && field.y > start.y + start.height)
  assert.equal(await header.locator(':scope > span:first-child').isVisible(), false)
  assert(await search.evaluate(el => el.tabIndex === 0 && getComputedStyle(el).opacity === '1'))
  const selected = page.locator('[data-ov-rail] button[aria-current=page]')
  assert(await selected.evaluate(el => {
    const marker = getComputedStyle(el, '::after')
    const { x, height } = el.getBoundingClientRect()
    return x > 0 && x + parseFloat(marker.left) === 0 && parseFloat(marker.width) < x &&
      parseFloat(marker.height) > 0 && parseFloat(marker.height) < height
  }))
  await search.focus()
  await page.keyboard.type('abc')
  assert.equal(await search.inputValue(), 'abc')
  assert.deepEqual(await positions(), initial)
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  await page.keyboard.type('xyz')
  assert.equal(await search.inputValue(), 'xyz')
  await header.locator('input + button').click()
  assert.equal(await search.inputValue(), '')
  await options.click()
  await page.getByRole('menu').waitFor()
  await page.keyboard.press('Escape')
  await add.click({ trial: true })
}

async function checkSettingsInset(page) {
  const settings = page.locator('[data-ov-settings]')
  const tabs = await settings.locator('.vk-page-tabs').boundingBox()
  const search = await settings.locator('.ov-settings-search').boundingBox()
  const panel = await settings.boundingBox()
  assert(search.y > panel.y && tabs.y === search.y, 'Settings tabs should align with the top of the settings search box')
}

async function returnToModels(page) {
  await button(page, 'Models').click()
  await page.locator('.ov-models [data-brand=openai]').click()
}

// Exercise DSH's own update indicator with a simulated desktop bridge. No
// download or native installer is started by the test.
// 只模拟桌面更新桥接，使用 DSH 原按钮，不触发下载或原生安装。
async function checkDesktopUpdate(page, rail) {
  const footer = page.locator('[data-slot="sidebar.settings"]')
  const action = button(footer, 'Update')
  const models = rail.locator('[data-ov-models-shortcut]')
  const emit = state => page.evaluate(state => window.sendDesktopUpdate(state), state)
  await action.waitFor()
  const box = await action.boundingBox()
  const model = await models.boundingBox()
  const gear = await button(rail, 'Settings').boundingBox()
  assert.equal(box.x, model.x)
  assert.equal(box.width, model.width)
  assert.equal(box.height, model.height)
  assert.equal(model.y - box.y, gear.y - model.y)
  assert(box.y + box.height < model.y)
  assert.equal(await action.innerText(), '')
  await action.hover()
  await page.getByRole('tooltip').filter({hasText: '0.4.1-alpha.1'}).waitFor()
  await action.click()
  assert.equal(await page.evaluate(() => window.desktopUpdateOpens), 1)
  await emit({phase: 'downloading', version: '0.4.1-alpha.1', percent: 100})
  const progress = button(footer, '100%')
  await progress.waitFor()
  assert.equal(await progress.innerText(), '100%')
  assert.deepEqual(await progress.boundingBox(), box)
  await emit({phase: 'verifying', version: '0.4.1-alpha.1'})
  const busy = footer.locator('button[aria-disabled=true]')
  await busy.waitFor()
  await busy.evaluate(node => node.click())
  assert.equal(await page.evaluate(() => window.desktopUpdateOpens), 1)
  await emit({phase: 'idle'})
  await busy.waitFor({state:'detached'})
  assert.deepEqual(await models.boundingBox(), model)
  await emit({phase: 'available', version: '0.4.1-alpha.1'})
  await action.waitFor()
  await page.mouse.move(400, 200)
}

// Exercise desktop markup in Chromium. Window controls and dragging still need Electron.
// 在 Chromium 中验证桌面布局分支，原生窗口按钮和拖动区仍需在真机复测。
export async function checkDesktopWorkspace(page, platform) {
  await page.addInitScript(platform => {
    window.desktopUpdateOpens = 0
    // Both DSH's update indicator and Git long polls observe the same bridge.
    // 桌面更新指示器和 Git 长轮询分别订阅，同一状态应投递给所有仍然挂载的监听器。
    let current = { phase: 'available', version: '0.4.1-alpha.1' }
    const listeners = new Set()
    window.sendDesktopUpdate = state => {
      current = state
      for (const listener of listeners) listener(state)
    }
    window.dshDesktop = {
      protocolVersion: 1,
      keyboard: { subscribe: () => () => {} },
      updates: {
        status: async () => current,
        subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener) } },
        async open() { window.desktopUpdateOpens++ },
      },
    }
    const init = () => {
      if (!document.documentElement) return
      document.documentElement.dataset.platform = platform
      if (platform === 'win32') {
        document.documentElement.dataset.windowsTitlebar = ''
        document.documentElement.style.setProperty('--dsh-windows-titlebar-height', '40px')
      }
      observer.disconnect()
    }
    const observer = new MutationObserver(init)
    observer.observe(document, { childList: true })
    init()
  }, platform)
  await page.reload()
  const rail = page.locator('[data-ov-rail]')
  const profile = button(page, 'Account menu')
  const plugins = button(page.locator('[data-slot=sidebar]'), 'Plugins')
  const settings = button(rail, 'Settings')
  await rail.waitFor()
  await checkDesktopUpdate(page, rail)
  if (platform === 'win32') {
    const toggle = page.locator('[data-sidebar-toggle]')
    await checkBrand(page, toggle)
    await toggle.click()
    // Windows keeps the toggle in the sidebar. Only macOS moves it to shell.leading.
    // Windows 折叠后仍使用原侧栏按钮，只有 macOS 会把它移至窗口左上角。
    const folded = page.locator('[data-sidebar-collapsed] [data-sidebar-toggle]')
    await folded.waitFor()
    assert((await folded.boundingBox()).x >= (await rail.boundingBox()).width)
    await plugins.click()
    await page.locator('[data-ov-panel="plugins"]').waitFor()
    await checkPluginTabs(page)
    await button(rail, 'Back to chat').click()
    await folded.click()
    await folded.waitFor({ state: 'detached' })
    await checkBrand(page, toggle)
    console.log('Windows title bar, collapsed sidebar and plugin directory passed in Chromium')
    return
  }
  const checkRail = async () => {
    await rail.waitFor()
    const strip = await rail.boundingBox()
    const bar = await page.locator('[data-ov-workspace-bar]').boundingBox()
    assert(strip.x === 0 && strip.y >= bar.height && strip.y + strip.height === page.viewportSize().height)
    for (const control of [plugins, settings, profile]) {
      await control.waitFor()
      const box = await control.boundingBox()
      assert(box.x >= 0 && box.x + box.width <= strip.width && box.y >= strip.y)
    }
  }
  await checkRail()
  await checkBrand(page, page.locator('[data-sidebar-toggle]'))
  await page.locator('[data-sidebar-toggle]').click()
  const seat = page.locator('[data-shell-leading]')
  await seat.waitFor()
  const inset = (await seat.boundingBox()).x
  assert.equal(await page.locator('[data-ov-panel-brand]').isVisible(), false)
  await checkRail()
  await settings.click()
  const fold = page.locator('[data-ov-panel="settings"] [data-ov-panel-heading] button')
  await fold.click()
  await page.locator('[data-ov-settings] > nav').waitFor({ state: 'hidden' })
  assert((await fold.boundingBox()).x >= inset)
  await plugins.click()
  await page.locator('[data-ov-panel="plugins"]').waitFor()
  await checkRail()
  await checkPluginTabs(page)
  await button(rail, 'Back to chat').click()
  await seat.waitFor()
  await page.evaluate(() => document.documentElement.toggleAttribute('data-fullscreen', true))
  await checkRail()
  const fullscreen = await seat.boundingBox()
  assert(fullscreen.x < inset && fullscreen.x >= (await rail.boundingBox()).width)
  await page.evaluate(() => document.documentElement.removeAttribute('data-fullscreen'))
  assert.equal((await seat.boundingBox()).x, inset)
  await seat.getByRole('button').first().click()
  await page.locator('[data-sidebar-toggle]').waitFor()
  await page.evaluate(() => document.documentElement.toggleAttribute('data-fullscreen', true))
  await checkBrand(page, page.locator('[data-sidebar-toggle]'))
  await page.evaluate(() => document.documentElement.removeAttribute('data-fullscreen'))
  console.log('macOS sidebar layout, panel switching and fullscreen geometry passed in Chromium')
}

async function checkQuickSettings(page, bar) {
  const viewport = page.viewportSize()
  await page.setViewportSize({ width: 1280, height: 820 })
  const main = page.locator('[data-conversation-content][data-conversation-variant=main]:visible').first()
  const width = () => main.evaluate(el => parseFloat(getComputedStyle(el).getPropertyValue('--dsh-chat-content-width-resolved')))
  const popup = page.locator('.ov-quick-popup:visible')
  const choose = async (group, name) => {
    await bar.locator('[data-ov-command=app]').click()
    await popup.getByRole('menuitem', { name: group }).click()
    await page.getByRole('menuitem', { name, exact: true }).filter({ visible: true }).click()
    await popup.waitFor({ state: 'hidden' })
  }
  await page.waitForFunction(() => {
    const el = document.querySelector('[data-conversation-variant=main][data-conversation-content]')
    const column = el && parseFloat(getComputedStyle(el).getPropertyValue('--dsh-conversation-column-width'))
    return column > 900 && column === el.offsetWidth && !document.querySelector('[data-animating][data-rightbar-collapsed]')
  })
  const original = await width()
  const preference = () => page.evaluate(() => localStorage.getItem('dsh.conversation.contentWidth'))
  const saved = await preference()
  const widths = {}
  for (const [id, label] of Object.entries({ compact: 'Compact', wide: 'Wide', xwide: 'Extra wide', full: 'Full width', standard: 'Standard' })) {
    await choose(/^Reading width/, label)
    await page.locator(id === 'standard' ? 'html:not([data-ov-reading-width])' : 'html[data-ov-reading-width="' + id + '"]').waitFor()
    widths[id] = await width()
    assert.equal(await preference(), saved)
  }
  assert.equal(widths.standard, original)
  assert(widths.compact < original && original < widths.wide && widths.wide < widths.xwide && widths.xwide < widths.full)
  assert(widths.full < (await main.boundingBox()).width)
  await choose(/^Font size/, '16 px')
  await page.waitForFunction(() => getComputedStyle(document.body).getPropertyValue('--dsh-content-font-size').trim() === '16px')
  await choose(/^Theme/, 'Dark')
  await active(page, 'dark').waitFor()
  await choose(/^Theme/, 'Follow system')
  await active(page, 'light').waitFor()
  await choose(/^Language/, '中文')
  await page.locator('html[lang^="zh"]').waitFor()
  await choose(/^语言/, 'English')
  await page.locator('html[lang^="en"]').waitFor()
  await page.setViewportSize(viewport)
}

export async function checkTheme(page, home, host) {
  await button(page, 'General').click()
  const panel = controls(page)
  await panel.waitFor()
  assert.equal(await page.locator('html:is([data-ov-skin],[data-ov-square])').count(), 0)
  assert.equal(await panel.locator('[data-ov-choice][aria-pressed=true]').count(), 0)
  const bar = page.locator('[data-ov-workspace-bar]')
  assert.equal(await bar.count(), 0)
  const measurements = () => page.locator('[data-ov-settings]').evaluate(root => {
    const selectors = ['.ov-settings-search input', '.ov-settings-group',
      '.vk-nav-item', '.vk-nav-item svg', '.ov-appearance', '.ov-swatches button[aria-pressed=false]']
    return Object.fromEntries(selectors.map(selector => {
      const el = root.querySelector(selector)
      const style = getComputedStyle(el)
      return [selector, [style.fontSize, style.fontWeight, style.lineHeight, el.clientHeight]]
    }))
  })
  const nativeSize = await measurements()
  await checkLoadingRings(page, host)
  const choose = async (id, expected = id) => {
    const selector = '[data-ov-choice="vulcan-' + id + '"]'
    await panel.locator(selector).click()
    await panel.locator(selector + '[aria-pressed=true]').waitFor()
    await active(page, expected).waitFor()
    await checkLoadingRings(page, host)
    await bar.waitFor()
    const { width } = page.viewportSize()
    assert.deepEqual(await bar.boundingBox(), { x: 0, y: 0, width, height: 40 })
    const settings = await page.locator('[data-ov-settings]').boundingBox()
    const heading = await page.locator('.ov-settings-heading h1').boundingBox()
    const nav = await page.locator('[data-ov-settings] > nav').boundingBox()
    assert.equal(settings.y, 40)
    assert.equal(settings.x, (await bar.locator('[data-ov-rail]').boundingBox()).width)
    assert.equal(settings.y + settings.height, (await page.locator('[data-ov-status]').boundingBox()).y)
    assert(heading.x >= nav.x + nav.width && heading.y >= 0 && heading.y + heading.height <= settings.y)
    assert.equal(await page.locator('.ov-settings-back').isVisible(), false)
    const menu = await bar.locator('[data-ov-web-menu]').boundingBox()
    assert(menu.x + menu.width > width - 12 && menu.x + menu.width <= width)
    assert.equal(await page.locator('[data-windows-menu], [data-window-controls], html[data-windows-titlebar]').count(), 0)
    const general = page.locator('[data-ov-settings-section="general"]')
    assert(await general.evaluate(root => {
      const card = root.querySelector('[data-slot="settings.general.group"]').parentElement
      const marker = getComputedStyle(card.previousElementSibling, '::before')
      const choice = root.querySelector('[data-ov-choice][aria-pressed=true]')
      const accent = getComputedStyle(choice).borderColor
      const toggles = root.querySelectorAll('[role=switch][aria-checked=true]:enabled')
      return parseFloat(marker.width) > 0 && parseFloat(marker.height) > 0 &&
        Array.from(toggles).every(toggle => getComputedStyle(toggle).backgroundColor === accent)
    }))
    assert.deepEqual(await measurements(), nativeSize, id + ' must preserve host typography and control heights')
    assert.equal(await page.locator('body[data-ds-dark-theme]').count(), Number(expected !== 'light'))
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await choose('auto', 'light')
  const filter = page.locator('[data-ov-settings] nav').getByRole('searchbox')
  await filter.fill('gener')
  await filter.evaluate(el => el.setSelectionRange(0, 2))
  const edit = button(bar, 'Edit')
  await edit.click()
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click()
  assert.equal(await filter.inputValue(), 'ner')
  await edit.click()
  await page.getByRole('menuitem', { name: 'Undo', exact: true }).click()
  assert.equal(await filter.inputValue(), 'gener')
  await filter.fill('')
  await button(page, 'Back to chat').click()
  const toggle = page.locator('[data-sidebar-toggle]')
  await toggle.waitFor()
  await checkSidebarTools(page)
  const rect = await toggle.boundingBox()
  const sidebar = await page.locator('[data-slot="sidebar"] > div').boundingBox()
  const rail = bar.locator('[data-ov-rail]')
  const strip = await rail.boundingBox()
  const plugins = button(page.locator('[data-slot=sidebar]'), 'Plugins')
  const account = button(page, 'Account menu')
  const gear = button(rail, 'Settings')
  const models = rail.locator('[data-ov-models-shortcut]')
  const repository = page.locator('[data-ov-status] a')
  assert.equal(await repository.getAttribute('href'), 'https://github.com/OpenVulcan/dsh-openvulcan')
  assert.match(await repository.innerText(), /^dsh-openvulcan v\d+\.\d+\.\d+/)
  assert.equal(await repository.locator('svg').count(), 1)
  assert((await models.boundingBox()).y < (await gear.boundingBox()).y)
  await models.click()
  await page.locator('[data-ov-settings-section=models] .ov-library').waitFor()
  await button(rail, 'Back to chat').click()
  await page.locator('[data-global-panel]:visible').waitFor({ state: 'hidden' })
  assert(rect.x >= sidebar.x + sidebar.width && rect.y >= 0 && rect.y + rect.height <= (await bar.boundingBox()).height)
  assert(strip.x === 0 && strip.height === page.viewportSize().height)
  for (const control of [plugins, account, gear]) {
    const box = await control.boundingBox()
    assert(box.x >= 0 && box.x + box.width <= strip.width)
  }
  assert((await gear.boundingBox()).y < (await account.boundingBox()).y)
  const pencil = await edit.boundingBox()
  assert(pencil.x + pencil.width <= (await button(bar, 'Application').boundingBox()).x)
  await toggle.click()
  await page.locator('[data-sidebar-collapsed] [data-sidebar-toggle] > svg:visible').waitFor()
  const fold = bar.locator('[data-ov-panel-heading] button')
  const checkDirectory = async (entry, id, selector) => {
    await entry.click()
    await page.locator('[data-ov-panel="' + id + '"]').waitFor()
    const directory = page.locator(selector)
    await directory.waitFor()
    await bar.locator('[data-ov-panel-brand]').waitFor()
    assert.equal((await page.locator('[data-global-panel]').boundingBox()).x, strip.width)
    assert.equal(await toggle.isVisible(), false)
    assert.equal(await account.isVisible(), true)
    await fold.click()
    await directory.waitFor({ state: 'hidden' })
    assert.equal((await page.locator('[data-ov-status]').boundingBox()).x, strip.width)
    await fold.click()
    await directory.waitFor()
  }
  await checkDirectory(plugins, 'plugins', '[data-plugin-scroll-list]')
  await checkPluginTabs(page)
  const panels = page.locator('[data-slot=sidebar]')
  await checkDirectory(button(panels, 'Automation tasks'), 'schedules', '[data-testid=task-manager-page] input[type=search]')
  // The host ships review as an optional bundle. 评审由宿主可选组件提供。
  const review = button(panels, 'Code review')
  if (await review.count()) await checkDirectory(review, 'forge-review', '[data-forge-review-list]')
  const environment = button(panels, 'Environment variables')
  const launch = await environment.boundingBox()
  assert(launch.x >= 0 && launch.x + launch.width <= strip.width)
  await checkDirectory(environment, 'settings', '[data-ov-settings] > nav')
  const variables = page.locator('[data-ov-settings] [data-ov-environment]')
  await variables.waitFor()
  await checkSettingsInset(page)
  await variables.locator('[data-scope=workspace]').click()
  await variables.locator('[data-scope=workspace][aria-current=page]').waitFor()
  await variables.locator('.vk-tabstrip-ink[data-visible=true]').waitFor()
  await checkDirectory(gear, 'settings', '[data-ov-settings] > nav')
  await button(rail, 'Back to chat').click()
  await page.locator('[data-global-panel]:visible').waitFor({ state: 'hidden' })
  await page.locator('[data-sidebar-collapsed] [data-sidebar-toggle]').click()
  // The content can reach its final width while the frame is still sliding.
  // 内容宽度先于侧栏动画稳定，等宿主收尾后再比较搜索前后的坐标。
  await page.waitForFunction(width =>
    document.querySelector('[data-slot="sidebar"] > div:not([data-sidebar-animating])')?.getBoundingClientRect().width === width, sidebar.width)
  await checkSidebarTools(page)
  const viewport = page.viewportSize()
  await page.setViewportSize({ width: 425, height: 780 })
  const opener = page.locator('[data-sidebar-opener]')
  assert.equal(await rail.isVisible(), false)
  await opener.click()
  await page.locator('[data-sidebar-drawer]:not([data-sidebar-collapsed]) [data-sidebar-toggle]').waitFor()
  assert.equal(await opener.isVisible(), false)
  await page.keyboard.press('Escape')
  await opener.waitFor()
  await page.setViewportSize(viewport)
  await checkQuickSettings(page, bar)
  await button(bar, 'Application').click()
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
  await panel.waitFor()
  await page.emulateMedia({ colorScheme: 'dark' })
  await active(page, 'dark').waitFor()
  await page.emulateMedia({ colorScheme: 'light' })
  await active(page, 'light').waitFor()
  await page.locator('html[data-ov-square]').waitFor()
  const square = panel.getByRole('switch')
  assert(await square.isDisabled())
  assert.equal(await square.getAttribute('aria-checked'), 'true')
  assert.equal(await page.locator('.ov-settings-pane').evaluate(el => getComputedStyle(el).borderTopLeftRadius), '0px')
  const expected = hostTokens(host)
  const checkTokens = async () => {
    const actual = await page.evaluate(() => [...document.body.style].filter(k => k.startsWith('--dsw-')).sort())
    // Older hosts ignore additional variables. Every token they do use must be themed.
    // 旧宿主忽略新增变量，实际引用的变量必须全部覆盖。
    assert.deepEqual(expected.filter(name => !actual.includes(name)), [], 'Missing host theme tokens')
  }
  await choose('light')
  await checkTokens()
  await choose('dark')
  await checkTokens()
  const font = await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--dsh-content-font-size'))
  await button(page, 'Increase font size').click()
  await page.waitForFunction(prev => getComputedStyle(document.body).getPropertyValue('--dsh-content-font-size') !== prev, font)
  await active(page, 'dark').waitFor()
  await panel.locator('[data-ov-choice=vulcan-dark][aria-pressed=true]').waitFor()
  await nativeLight(page).click()
  await page.locator('html:not([data-ov-skin]):not([data-ov-square])').waitFor()
  await panel.getByRole('switch').click()
  await page.locator('html:not([data-ov-skin])[data-ov-square]').waitFor()
  await checkLoadingRings(page, host)
  await panel.locator('.ov-skin-title button').waitFor({ state: 'detached' })
  await bar.waitFor({ state: 'detached' })
  assert.equal((await page.locator('[data-ov-settings]').boundingBox()).y, 0)
  assert.equal(await nativeLight(page).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('body[data-ds-dark-theme]').count(), 0)
  await choose('command')
  await checkTokens()
  await page.screenshot({ path: path.join(home, 'theme.png') })
  await returnToModels(page)
  await checkSettingsInset(page)
  console.log('Vulcan themes and', expected.length, 'host tokens passed')
}

const nativeLight = page => page.locator('button[aria-pressed]:not([data-ov-choice])').filter({ hasText: /^Light$/ })

export async function restoreTheme(page) {
  await active(page, 'command').waitFor()
  await button(page, 'General').click()
  const panel = controls(page)
  await panel.locator('[data-ov-choice=vulcan-command][aria-pressed=true]').waitFor()
  await panel.locator('.ov-skin-title button').click()
  await panel.locator('[role=switch][aria-checked=true]').waitFor()
  await page.locator('html:not([data-ov-skin])[data-ov-square]').waitFor()
  assert.equal(await nativeLight(page).getAttribute('aria-pressed'), 'true')
  await panel.getByRole('switch').click()
  await page.locator('html:not([data-ov-square])').waitFor()
  await panel.waitFor()
  assert.deepEqual(await page.evaluate(() => [...document.body.style].filter(k => /^--(?:ov-|dsw-)/.test(k))), [])
  await returnToModels(page)
  console.log('Vulcan theme restart and native restoration passed')
}
