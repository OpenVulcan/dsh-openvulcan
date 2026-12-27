import assert from 'node:assert/strict'
import { spawn, execFileSync, execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { stripVTControlCharacters } from 'node:util'
import { chromium } from 'playwright-core'
import { login, enable, chat, disconnect, checkPicker, checkDisabled } from './plan-check.mjs'
import { accountSwitch, createNativeProvider, checkNativeProvider, checkRestoredWindow, mediaSelection } from './library-check.mjs'
import { fixtureKey } from '../tests/images-upstream.mjs'
import { versions } from './versions.mjs'
import { dynamic } from './dynamic-check.mjs'
import { checkLocaleUpgrade } from './locale-upgrade-check.mjs'
import { checkTheme, restoreTheme } from './theme-check.mjs'

const selected = process.argv.slice(2)
const targets = selected.length ? selected : versions
assert(targets.every(v => versions.includes(v)), 'Unsupported matrix version')
const manifest = JSON.parse(readFileSync('packages/openvulcan/package.json'))
const filename = manifest.name.slice(1).replace('/', '-') + '-' + manifest.version + '.tgz'
const archive = path.resolve('dist', filename)
const sha256 = createHash('sha256').update(readFileSync(archive)).digest('hex')
const base = path.resolve('.matrix')
mkdirSync(base, { recursive: true })
// Run outside the source tree so Node cannot see development-only dependencies.
// 在源码树外安装，避免宿主从开发目录误加载依赖。
const run = mkdtempSync(path.join(tmpdir(), 'dsh-openvulcan-'))
const node = process.env.MATRIX_NODE || process.execPath
console.log('Run:', run, '\nSHA256:', sha256)

function environment(home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^DSH_|^DEEPSEEK_|^npm_|(?:KEY|SECRET|TOKEN|PASSWORD)$/i.test(key)))
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') ?? 'PATH'
  env[pathKey] = path.dirname(node) + path.delimiter + env[pathKey]
  return { ...env, OPENAI_API_KEY: fixtureKey, DSH_HOME: home, DSH_AGENTS_HOME: path.join(home, 'agents'), DSH_TELEMETRY_MODE: 'DISABLED' }
}

function harness(version) {
  const home = path.join(run, version)
  mkdirSync(home)
  writeFileSync(path.join(home, '.credentials.yaml'), JSON.stringify({ version: 1, records: {
    'llm-pi-ai/minimax-cn': { kind: 'api-key', key: 'fixture-mini-cn' },
    'llm-pi-ai/openai-codex': { kind: 'grant', payload: {
      type: 'oauth', access: 'fixture-codex-access', refresh: 'fixture-rotate',
      accountId: 'fixture-codex-id', expires: Date.now() + 3600000,
    } },
  } }))
  // DSH_HOME isolates settings, but Windows otherwise still uses the real Documents folder.
  // 只设 DSH_HOME 不会隔离 Windows 文档目录，还要指定首次创建工作区的位置。
  writeFileSync(path.join(home, 'cordis.patch.yml'), JSON.stringify([
    { id: 'llm-pi-ai', config: { providers: { 'openai-codex': {}, 'minimax-cn': {} } } },
    { id: 'workspace-controller', config: { documentsDirectory: home } },
  ]))
  const dir = path.join(base, version)
  mkdirSync(dir, { recursive: true })
  const pkg = path.join(dir, 'node_modules/@deepseek-ai/dsh')
  const bin = path.join(pkg, 'lib/bin.js')
  // A second install changes the ctime of a shared hard link. DSH watches
  // that timestamp and would reload another profile mid-interaction.
  // 并行安装会改变硬链接的 ctime，触发其他宿主在操作途中热重载。
  const options = { env: { ...environment(home), pnpm_config_package_import_method: 'copy' }, cwd: home, windowsHide: true }
  if (!existsSync(bin)) {
    execSync('npm install --prefer-online --no-audit --no-fund --prefix . @deepseek-ai/dsh@' + version,
      { ...options, cwd: dir, stdio: 'inherit' })
  }
  assert.equal(JSON.parse(readFileSync(path.join(pkg, 'package.json'))).version, version)
  function cli(...args) {
    return execFileSync(node, [bin, ...args], { ...options, encoding: 'utf8', timeout: 90000 })
  }

  async function web(browser, test) {
    const host = spawn(node, ['--import', new URL('../tests/plan-upstream.mjs', import.meta.url).href, bin, 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], options)
    const exited = new Promise(resolve => host.once('exit', resolve))
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1260, height: 800 } })
    const page = await context.newPage()
    page.setDefaultTimeout(10000)
    const errors = []
    page.on('pageerror', e => errors.push((e.stack || e.message).replace(/https?:\/\/[^/]+\//g, '/')))
    let log = ''
    try {
      const url = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Web startup timed out')), 35000)
        timeout.unref()
        host.on('error', reject)
        host.once('exit', code => reject(new Error('Web exited: ' + code)))
        for (const pipe of [host.stdout, host.stderr]) pipe.on('data', chunk => {
          log += stripVTControlCharacters(chunk.toString())
          const url = log.match(/http:\/\/127\.0\.0\.1:\d+\S*(?=\r?\n)/)?.[0]
          if (url) { clearTimeout(timeout); resolve(url) }
        })
      })
      await context.route('https://auth.openai.com/**', route => route.fulfill({ status: 200, body: 'Fixture' }))
      await page.goto(url)
      await test(page, home)
      assert.deepEqual(errors, [])
    } catch (err) {
      await page.screenshot({ path: path.join(home, 'failure.png') }).catch(() => {})
      const summary = [log.slice(-900), (await page.locator('body').innerText().catch(() => '')).slice(-600),
        ...errors, err.message].join('\n').replace(/http\S+|[\w-]{40,}/g, '[redacted]')
      throw new Error(summary)
    } finally {
      await context.close()
      host.kill()
      await exited
    }
  }
  return { cli, web, home }
}

function button(page, name) {
  return page.getByRole('button', { name, exact: typeof name === 'string' })
}
const modelButton = page => button(page, /^Select model/)

async function settings(page) {
  await button(page, 'Account menu').click()
  await page.getByRole('menuitem', {name: 'Settings', exact: true}).click()
  assert.equal(await button(page, 'OpenVulcan').count(), 0)
  await button(page, 'Models').click()
  const panel = page.locator('[data-global-panel] [data-ov-settings]')
  await panel.locator('[data-brand=openai]').waitFor()
  assert.equal(await page.locator('[data-shortcut-modal=settings], #root[inert]').count(), 0)
  assert.equal(await button(panel, 'Back to chat').count(), 1)
  const size = await panel.boundingBox()
  assert.equal(size.width, page.viewportSize().width)
  assert.equal(size.height, page.viewportSize().height)
  await panel.locator('[data-brand=openai]').click()
  assert.equal(await panel.locator('.ov-models').count(), 1)
  assert.equal(await button(page, 'Add model provider').count(), 0)
}

async function closeSettings(page) {
  await button(page, 'Back to chat').click()
  await page.locator('[data-ov-settings]').waitFor({ state: 'detached' })
}

async function checkComponents(page) {
  const row = id => page.locator('[data-plugin-row$=":openvulcan-' + id + '"]')
  const toggle = async (id, enabled) => {
    await button(page, 'Plugins').click()
    if (!await row(id).isVisible()) await page.getByText(/OpenVulcan/i).first().click()
    await row(id).waitFor()
    const controller = row('models')
    assert.equal(await controller.getByRole('button').count(), 0)
    assert.equal(await controller.getByRole('switch').count(), 1)
    await controller.locator('img').waitFor()
    await row(id).locator('[role=switch][aria-checked=' + !enabled + ']').click()
    await row(id).locator('[role=switch][aria-checked=' + enabled + ']').waitFor()
  }
  const nativeModels = async () => {
    await button(page, 'Account menu').click()
    await page.getByRole('menuitem', { name: 'Settings', exact: true }).click()
    await button(page, 'Models').click()
    await button(page, 'Add model provider').waitFor()
    assert.equal(await page.locator('.ov-models').count(), 0)
  }
  await closeSettings(page)
  await toggle('model-manager', false)
  await nativeModels()
  await button(page, 'General').click()
  await page.locator('.ov-appearance').waitFor()
  await closeSettings(page)

  // The parent dependency must not reset the disabled state of a child.
  // 主控停用再恢复时，原本关闭的子插件应当保持关闭。
  await toggle('models', false)
  await nativeModels()
  await page.locator('[data-shortcut-modal=settings]').waitFor()
  assert.equal(await page.locator('[data-ov-settings]').count(), 0)
  await page.keyboard.press('Escape')
  await toggle('models', true)
  await nativeModels()
  await closeSettings(page)
  await toggle('model-manager', true)
  await settings(page)
  await button(page, 'General').click()
  await page.locator('[data-ov-choice=vulcan-light]').click()
  await page.locator('html[data-ov-skin=vulcan-light][data-ov-square]').waitFor()
  await closeSettings(page)
  await toggle('theme', false)
  await settings(page)
  await button(page, 'General').click()
  await button(page, 'Increase font size').waitFor()
  assert.equal(await page.locator('.ov-appearance, html[data-ov-skin], html[data-ov-square]').count(), 0)
  await closeSettings(page)
  await toggle('theme', true)
  await settings(page)
  await page.locator('html[data-ov-skin=vulcan-light][data-ov-square]').waitFor()
  await button(page, 'General').click()
  await page.locator('.ov-skin-title button').click()
  await page.locator('html:not([data-ov-skin]):not([data-ov-square])').waitFor()
  await button(page, 'Models').click()
  await page.locator('.ov-library [data-brand=openai]').click()
  console.log('Controller dependency, independent feature switches and preference restoration passed')
}

async function checkSettingsPage(page, home) {
  const viewport = page.viewportSize()
  const panel = page.locator('[data-global-panel] [data-ov-settings]')
  const menu = panel.locator(':scope > nav')
  const search = menu.getByRole('searchbox')
  const settingsKey = process.platform === 'darwin' ? 'Meta+Alt+,' : 'Control+Alt+,'
  // Watch the transition too. A portal that opens then closes can still steal focus.
  // 同时检查切换过程，防止瞬间挂载的遮罩抢走焦点。
  await page.evaluate(() => {
    window.settingsModals = 0
    window.settingsObserver = new MutationObserver(records => {
      for (const record of records) for (const node of record.addedNodes) {
        const modal = '[data-shortcut-modal=settings]'
        if (node instanceof Element && (node.matches(modal) || node.querySelector(modal))) window.settingsModals++
      }
    })
    window.settingsObserver.observe(document.body, { subtree: true, childList: true })
  })
  await closeSettings(page)
  await button(page, 'Account menu').waitFor()
  await page.keyboard.press(settingsKey)
  await panel.waitFor()
  await button(panel, 'Open configuration file').waitFor()
  assert.equal(await page.locator('[data-slot=sidebar]:visible, [data-composer-dock]').count(), 0)
  for (const label of ['Agent presets', 'Remote connection', 'General']) {
    await button(menu, label).click()
    await panel.getByRole('heading', { level: 1, name: label, exact: true }).waitFor()
    assert.equal(await panel.getByRole('heading', { name: label, exact: true }).count(), 1)
  }
  await panel.locator('.ov-appearance').waitFor()
  await page.screenshot({ path: path.join(home, 'general.png') })
  await page.setViewportSize({ width: 1920, height: 900 })
  const heading = await panel.locator('h1').boundingBox()
  const content = await panel.locator('.ov-settings-pane').boundingBox()
  assert(Math.abs(heading.x - (content.x + (content.width - 768) / 2)) < 12)
  await page.setViewportSize({ width: 450, height: 780 })
  await page.screenshot({ path: path.join(home, 'narrow.png') })
  const back = await button(menu, 'Back to chat').boundingBox()
  assert(back.x >= 0 && back.x + back.width <= 450 && back.y >= 0 && back.y < 60)
  await search.fill('mod')
  assert.equal(await button(menu, 'General').count(), 0)
  await search.press('Enter')
  await panel.locator('.ov-models').waitFor()
  await search.press('Escape')
  assert.equal(await search.inputValue(), '')
  await button(menu, 'General').waitFor()
  await page.setViewportSize(viewport)
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })
  await button(page, 'Account menu').waitFor()
  await page.keyboard.press(settingsKey)
  await panel.waitFor()
  await page.keyboard.press(settingsKey)
  await panel.waitFor({ state: 'detached' })
  await settings(page)
  assert.equal(await page.evaluate(() => {
    window.settingsObserver.disconnect()
    return window.settingsModals
  }), 0)
  console.log('Independent settings navigation, shortcuts and responsive layout passed')
}

async function picker(page) {
  await modelButton(page).click()
  const submenu = page.getByRole('menuitem').filter({ has: page.locator('.ov-menu-model') })
  const native = page.getByRole('menuitemradio', { name: /Native Doc/ }).first()
  await submenu.or(native).first().waitFor()
  if (await submenu.isVisible()) await submenu.click()
  await native.waitFor()
  await page.getByRole('group', { name: /codex/i }).getByRole('menuitemradio', { name: /GPT-6\.3 Astra/ }).waitFor()
  assert.equal(await page.getByText(/OpenVulcan Mock|Mock Count|Mock Echo/).count(), 0)
}

async function checkUsage(page, home) {
  const library = page.locator('.ov-library')
  const layout = await library.boundingBox()
  assert(layout.width > page.viewportSize().width - 300, 'model library does not fill the settings pane: ' + layout.width)
  const panel = page.locator('[data-global-panel] [data-ov-settings]')
  await panel.evaluate(el => {
    document.documentElement.setAttribute('data-windows-titlebar', '')
    document.documentElement.style.setProperty('--dsh-windows-titlebar-height', '40px')
  })
  const box = await panel.boundingBox()
  assert.equal(await panel.locator('.ov-settings-pane').evaluate(el => getComputedStyle(el).borderTopLeftRadius), '0px')
  assert.equal(box.y, 40)
  assert.equal(box.height, page.viewportSize().height - 40)
  await panel.evaluate(() => {
    document.documentElement.removeAttribute('data-windows-titlebar')
    document.documentElement.style.removeProperty('--dsh-windows-titlebar-height')
  })
  const tabs = panel.locator('.vk-tabstrip')
  const aligned = async () => {
    await page.waitForFunction(() => {
      const row = document.querySelector('.vk-dir-row[aria-current=page]')?.getBoundingClientRect()
      const ink = document.querySelector('.vk-tabstrip-ink[data-visible=true]')?.getBoundingClientRect()
      return row && ink && ink.width > 0 && Math.abs(row.left + row.right - ink.left - ink.right) < 1
    })
  }
  await aligned()
  await button(tabs, 'Model picker').click()
  await panel.locator('[data-panel=picker]').waitFor()
  await aligned()
  await button(tabs, 'Model library').click()
  await library.waitFor()
  await aligned()
  const search = library.locator('.ov-catalog-filters input')
  const routes = library.locator('.ov-route')
  const before = await routes.count()
  assert(before > 1)
  await search.fill('no-such-model-id')
  assert.equal(await routes.count(), 0)
  await search.clear()
  assert.equal(await routes.count(), before)
  await library.locator('.ov-catalog-filters select').selectOption('active')
  assert.equal(await library.locator('[data-enabled=false]').count(), 0)
  await library.locator('.ov-catalog-filters select').selectOption('all')
  const viewport = page.viewportSize()
  await page.setViewportSize({ width: 450, height: 790 })
  assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth))
  await button(tabs, 'Model catalog').click()
  await aligned()
  await button(tabs, 'Model library').click()
  await page.setViewportSize(viewport)
  await library.waitFor()
  await aligned()
  assert.deepEqual(await library.locator('[data-entry]').evaluateAll(es => es.map(e => e.dataset.entry)), ['openai-codex'])
  assert.equal(await library.locator('[data-brand=anthropic]').count(), 0)
  await library.locator('[data-entry=openai-codex]').click()
  await button(library, 'Refresh').waitFor()
  const meters = library.locator('.vk-meter')
  await meters.nth(2).waitFor()
  assert.deepEqual(await meters.evaluateAll(items => items.map(m => Number(m.getAttribute('aria-valuenow')))), [77, 42, 0])
  assert.equal(await library.getByText(/Resets/).count(), 2)
  assert(!(await library.innerText()).includes('fixture-codex'))
  await page.screenshot({ path: path.join(home, 'usage.png') })
  await library.locator('[data-brand=minimax]').click()
  await library.locator('[data-usage=minimax-cn] [role=progressbar]').first().waitFor()
  assert.deepEqual(await meters.evaluateAll(items => items.map(m => Number(m.getAttribute('aria-valuenow')))), [74, 65])
  assert(await meters.evaluateAll(items => items.every(m => m.querySelectorAll('i').length === 20)))
  const card = library.locator('[data-account=minimax-cn]')
  assert(await card.evaluate(el => el.clientWidth <= 400 && el.clientWidth < el.parentElement.clientWidth))
  await page.screenshot({ path: path.join(home, 'minimax.png') })
  await button(library, 'Add entry').click()
  const mini = page.locator('dialog.ov-modal')
  assert.equal(await mini.locator('[data-add=minimax-cn]').count(), 0)
  await mini.locator('[data-add=minimax]').click()
  await button(mini, 'Sign in with MiniMax').click()
  await mini.getByLabel('Account name').fill('Token plan test')
  await button(mini, 'Continue').click()
  const login = page.locator('[data-service=minimax] dialog')
  await login.getByText('OV-FIXTURE').waitFor()
  assert.equal(await login.getByRole('link').getAttribute('href'), 'https://platform.minimax.io/test')
  await page.screenshot({ path: path.join(home, 'device.png') })
  await button(login, 'Sign in with MiniMax').waitFor()
  await button(login, 'Close').click()
  await library.locator('[data-service=minimax] [role=progressbar]').first().waitFor()
  const account = library.locator('[data-service=minimax] [data-account]')
  await button(account, 'Account actions').click()
  await account.getByRole('menuitem').click()
  await button(account.getByRole('dialog'), 'Delete credential').click()
  await library.locator('[data-service=minimax]').waitFor({ state: 'detached' })
  await library.locator('[data-brand=openai]').click()
  const dialog = page.locator('dialog.ov-modal')
  await button(library, 'Add provider').click()
  await dialog.locator('[data-family=anthropic]').waitFor()
  assert.equal(await dialog.locator('[data-family=openai], [data-family=minimax]').count(), 0)
  await dialog.getByRole('searchbox').fill('stepfun-plan-cn')
  await dialog.locator('[data-family=stepfun]').click()
  assert.deepEqual(await dialog.locator('[data-add]').evaluateAll(es => es.map(e => e.dataset.add)),
    ['stepfun-plan-cn', 'stepfun-plan-global', 'stepfun-cn', 'stepfun-global'])
  await page.screenshot({ path: path.join(home, 'stepfun.png') })
  await button(dialog, 'Back').click()
  await dialog.getByRole('searchbox').fill('anthropic')
  await dialog.locator('[data-family=anthropic]').click()
  await dialog.locator('[data-add=anthropic]').click()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await library.waitFor()
  assert.equal(await library.locator('[data-brand=anthropic]').count(), 0)
  await button(library, 'Add entry').click()
  assert.equal(await dialog.locator('[data-add=openai-codex]').count(), 0)
  await dialog.locator('[data-add=openai]').click()
  await button(dialog, 'Add provider').click()
  await library.locator('[data-entry=openai]').click()
  assert.equal(await library.locator('.ov-quota').count(), 0)
  await button(library, 'Provider settings').click()
  await button(dialog, 'Remove provider').click()
  await button(dialog, 'Remove provider').click()
  await library.locator('[data-entry=openai]').waitFor({ state: 'detached' })
  await library.locator('[data-entry=openai-codex]').waitFor()
}

const usagePanel = page => page.locator('body > [role=dialog]:has([data-ov-usage-tip])')

async function checkAnchor(page, stat, panel) {
  const trigger = page.locator('[data-composer-stat=' + stat + ']:has(button[aria-expanded=true])')
  const box = await trigger.boundingBox()
  const card = await panel.boundingBox()
  assert(box && card && card.x > 0 && card.y > 0, 'Statistic must be on screen')
  assert(Math.abs(card.y + card.height - box.y + 8) <= 1, 'Card must sit above its trigger')
  assert(card.x < box.x + box.width && card.x + card.width > box.x, 'Card must align with its own trigger')
  const anchor = await trigger.evaluate(node => node.style.anchorName)
  assert(anchor && await panel.evaluate(node => node.style.positionAnchor) === anchor)
}

async function checkSessionDock(page, home) {
  const dock = page.locator('[data-composer-dock]')
  const press = stat => dock.locator('[data-composer-stat=' + stat + '] button').click()
  const native = page.locator('body > [role=dialog]:has([data-session-stats-usage])')
  const activity = page.locator('body > [role=dialog]:has([data-session-stats-details])')
  const tip = usagePanel(page)
  const surface = panel => panel.evaluate(node => {
    const css = getComputedStyle(node)
    return [css.backgroundColor, css.boxShadow, css.fontSize, css.padding, css.minWidth, css.borderRadius]
  })
  await press('usage')
  await native.waitFor()
  const reference = await surface(native)
  await press('openvulcan')
  await native.waitFor({ state: 'hidden' })
  await tip.waitFor()
  await checkAnchor(page, 'openvulcan', tip)
  assert.deepEqual(await surface(tip), reference)
  await page.screenshot({ path: path.join(home, 'session-usage.png') })
  await press('activity')
  await tip.waitFor({ state: 'hidden' })
  await activity.waitFor()
  await page.keyboard.press('Escape')
  await activity.waitFor({ state: 'hidden' })
}

async function checkPickerMotion(page, menu) {
  const root = menu.locator('button:has(.ov-menu-model)')
  const search = menu.getByRole('searchbox')
  const measure = () => menu.evaluate(async node => {
    await Promise.all(node.getAnimations({ subtree: true }).filter(animation =>
      animation.transitionProperty === 'width' || animation.animationName?.startsWith('ov-picker-'))
      .map(animation => animation.finished.catch(() => {})))
    return node.getBoundingClientRect().width
  })
  const width = await measure()
  await menu.evaluate(node => {
    node.dataset.transitions = ''
    node.addEventListener('transitionrun', e => {
      if (e.target === node && e.propertyName === 'width') node.dataset.transitions += 'w'
    })
    node.addEventListener('animationstart', e => {
      if (e.animationName === 'ov-picker-fade') node.dataset.transitions += 'f'
    })
  })
  await root.click()
  await search.waitFor()
  assert(await measure() > width)
  await page.keyboard.press('Escape')
  await root.waitFor()
  assert.equal(await measure(), width)
  const changes = await menu.getAttribute('data-transitions')
  assert.equal(changes.replaceAll('f', ''), 'ww')
  assert(changes.includes('f'))
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await root.click()
  await search.waitFor()
  await page.keyboard.press('Escape')
  await root.waitFor()
  assert.equal(await menu.getAttribute('data-transitions'), changes)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
}

async function checkDock(page, home) {
  await page.getByRole('menuitemradio', { name: /^MiniMax-M2\.7(?!-)/ }).first().click()
  await page.keyboard.press('Escape')
  const input = page.locator('[contenteditable=true]').first()
  await input.fill('Keep this unsent draft')
  const dock = page.locator('[data-ov-route=minimax-cn]')
  await dock.locator('meter').waitFor()
  assert.equal(await dock.locator('meter').evaluate(m => m.value), 65)
  await page.screenshot({ path: path.join(home, 'dock.png') })
  const reads = () => readFileSync(path.join(home, 'events.jsonl'), 'utf8').trim().split('\n')
    .filter(line => JSON.parse(line).endpoint === 'minimax-usage').length
  const before = reads()
  await dock.click()
  const tip = usagePanel(page)
  const meters = tip.getByRole('progressbar')
  await meters.first().waitFor()
  await checkAnchor(page, 'openvulcan', tip)
  assert.equal(await dock.getAttribute('title'), null)
  assert.deepEqual(await meters.evaluateAll(items => items.map(m => Number(m.getAttribute('aria-valuenow')))), [74, 65])
  assert.equal(await page.locator('[data-ov-settings]').count(), 0)
  await page.screenshot({ path: path.join(home, 'usage-tip.png') })
  await dock.click()
  await tip.waitFor({ state: 'hidden' })
  await dock.click()
  await tip.waitFor()
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  await dock.click()
  await tip.waitFor()
  await input.click()
  await tip.waitFor({ state: 'hidden' })
  assert.equal(reads(), before)
  assert.equal(await input.innerText(), 'Keep this unsent draft')
  await input.fill('')
  await modelButton(page).click()
  const menu = page.locator('[data-model-menu]')
  const rail = menu.locator('.vk-mr-rail')
  const slider = menu.getByRole('slider')
  await slider.waitFor()
  await checkPickerMotion(page, menu)
  const value = () => slider.getAttribute('aria-valuenow')
  const initial = await value()
  const last = await slider.getAttribute('aria-valuemax')
  assert.equal(await menu.locator('[data-ov-replaced]:visible').count(), 0)
  const box = await rail.boundingBox()
  const y = box.y + box.height / 2
  await page.mouse.move(box.x, y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width, y, { steps: 8 })
  assert.equal(await value(), last)
  await page.mouse.up()
  const ready = () => menu.locator('[role=slider][aria-disabled=false]').waitFor()
  await ready()
  await page.screenshot({ path: path.join(home, 'effort.png') })
  await slider.press('ArrowLeft')
  await menu.locator('[role=slider][aria-valuenow="' + (Number(last) - 1) + '"]').waitFor()
  await ready()
  await menu.locator('.vk-mr-reset').click()
  await menu.locator('[role=slider][aria-valuenow="' + initial + '"]').waitFor()
  await ready()
  await page.getByRole('menuitem', { name: 'Manage models', exact: true }).click()
  await page.locator('[data-service=minimax-cn] .ov-current').waitFor()
  await page.locator('[data-service=minimax-cn] .ov-quota [role=progressbar]').first().waitFor()
  await page.screenshot({ path: path.join(home, 'minimax.png') })
  await button(page, 'Back to chat').click()
  await picker(page)
  const search = menu.getByRole('searchbox')
  const rows = menu.locator('[data-menu-group] .ov-option-model')
  assert(await menu.locator('[data-menu-group-heading]').count() > 1)
  const all = await rows.count()
  await search.fill('gpt-6.3-astra')
  await menu.locator('.ov-option-model .ov-model-id svg').first().waitFor()
  assert(await rows.count() < all)
  assert(await menu.getByRole('group', { name: /codex/i }).locator('.ov-model-id').count() > 0)
  await search.fill('')
  await menu.getByText('Native Doc', { exact: true }).first().waitFor()
}

async function check(version, browser) {
  assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'), sha256)
  const { cli, web, home } = harness(version)
  await dynamic(path.join(base, version), path.join(home, 'test-catalog'), node)
  const config = () => cli('web', '--dump-config')
  assert(!config().includes(manifest.name))
  cli('plugin', '--profile', 'web', 'add', 'file:' + archive.replaceAll('\\', '/'))
  const installed = config()
  assert(installed.includes(manifest.name))
  assert(installed.includes('documentsDirectory:') && installed.includes(path.basename(run)))
  for (const file of ['lib/client.js', 'lib/index.js', 'lib/theme.js', 'lib/models.js']) {
    assert.deepEqual(readFileSync(path.join(home, 'profiles/web/node_modules', manifest.name, file)),
      readFileSync(path.join('dist/package', file)))
  }
  await checkLocaleUpgrade(path.join(home, 'locale-upgrade'), path.join(home, 'profiles/web/node_modules', manifest.name), manifest.name)
  console.log(version, 'installed')
  await web(browser, async page => {
    await button(page, 'Continue').click({ timeout: 35000 })
    // Opening settings too early cancels Harness's first workspace selection.
    // 先等待新配置自动选中默认工作区，再打开设置，避免打断宿主的首次工作区初始化。
    await modelButton(page).waitFor({ timeout: 35000 })
    await settings(page)
    await checkComponents(page)
    await closeSettings(page)
  })
  // Each activation checks the catalog. Use a fresh host for the fixture
  // that returns 404 only for its first check.
  // 每次重新启用都会检查清单，首个请求返回 404 的用例需要独立的宿主进程。
  await web(browser, async page => {
    await modelButton(page).waitFor({ timeout: 35000 })
    await settings(page)
    await checkSettingsPage(page, home)
    await checkTheme(page, home, path.join(base, version))
    await checkUsage(page, home)
    await createNativeProvider(page, home)
    await page.locator('[data-brand=openai]').click()
    await page.screenshot({ path: path.join(home, 'settings.png') })
    await mediaSelection(page, home, 'enable')
    await login(page, home)
    await closeSettings(page)
    await picker(page)
    await checkPicker(page, false)
    await page.getByRole('menuitemradio', { name: /Native Doc/ }).first().click()
    await page.keyboard.press('Escape')
    await button(page, /^Select model, current Native Doc/).waitFor()
  })
  console.log(version, 'native provider, Codex usage and model visibility passed')
  await web(browser, async page => {
    await button(page, /^Select model, current Native Doc/).waitFor({ timeout: 35000 })
    await settings(page)
    await restoreTheme(page)
    await mediaSelection(page, home, 'check')
    await enable(page, home)
    await checkRestoredWindow(page)
    await closeSettings(page)
    await picker(page)
    await checkDock(page, home)
    await checkPicker(page, true)
    await page.screenshot({ path: path.join(home, 'chatgpt-picker.png') })
    await chat(page, home)
    const planDock = page.locator('[data-composer-dock] [data-ov-route=openvulcan-chatgpt]')
    await planDock.waitFor()
    assert.equal(await planDock.locator('meter').count(), 0)
    await checkSessionDock(page, home)
    await settings(page)
    await mediaSelection(page, home, 'disable')
    await closeSettings(page)
    await page.getByText('Full access completed', { exact: true }).first().waitFor()
    const input = page.locator('[contenteditable=true]').first()
    await input.fill('/compact')
    await page.keyboard.press('Enter')
    await page.getByText(/Compacted [0-9]+ history items/).first().waitFor()
    await page.screenshot({ path: path.join(home, 'compact.png') })
  })
  console.log(version, 'manual compaction passed')
  await web(browser, async page => {
    await button(page, /^Select model, current GPT-6/).waitFor({ timeout: 35000 })
    await page.getByText('Fixture title', { exact: true }).first().click()
    await page.getByText('Full access completed', { exact: true }).first().waitFor()
    await checkDisabled(page, home)
    await page.locator('[contenteditable=true]').first().fill('Inline remote probe ' + 'history '.repeat(600))
    await button(page, 'Send message').click()
    await page.getByText('Inline verified', { exact: true }).first().waitFor()
  })
  await web(browser, async page => {
    await button(page, /^Select model, current GPT-6/).waitFor({ timeout: 35000 })
    await page.getByText('Fixture title', { exact: true }).first().click()
    await page.getByText('Inline verified', { exact: true }).first().waitFor()
    await page.locator('[contenteditable=true]').first().fill('Probe after restart')
    await button(page, 'Send message').click()
    await page.getByText('Inline restart verified', { exact: true }).first().waitFor()
    const trace = readFileSync(path.join(home, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s))
    assert.equal(trace.filter(e => e.endpoint === 'inline').length, 1)
    assert.deepEqual(trace.filter(e => e.endpoint === 'inline-result').map(e => e.restart), [false, true])
    assert.equal(trace.filter(e => e.endpoint === 'compact').length, 2)
    console.log(version, 'inline compaction, tool result and restart passed')
    await settings(page)
    await disconnect(page, home)
    await closeSettings(page)
    await picker(page)
    await checkPicker(page, false)
    await page.getByRole('menuitemradio', { name: /Native Doc/ }).first().click()
    await page.keyboard.press('Escape')
    await button(page, /^Select model, current Native Doc/).waitFor()
    await page.locator('[data-composer-dock] [data-ov-route=ov-fixture]').waitFor()
    await settings(page)
    await checkNativeProvider(page, home)
    await button(page.locator('.ov-models'), 'Model library').click()
    const library = page.locator('.ov-models')
    await button(library, 'Add provider').click()
    const modal = page.locator('dialog.ov-modal')
    await modal.locator('[data-family=open-design]').click()
    await modal.locator('[data-add=open-design]').click()
    await modal.locator('form input:not([type=password])').fill('Design test')
    await modal.locator('form input[type=password]').fill('fixture-design-key')
    await modal.locator('button[type=submit]').click()
    await modal.waitFor({ state: 'detached' })
    const gateway = library.locator('[data-service=open-design]')
    await gateway.getByText('Design test', { exact: true }).waitFor()
    assert.equal(await gateway.locator('.ov-quota').count(), 0)
    const toggle = gateway.locator('.ov-catalog-rows').getByRole('switch').first()
    await toggle.waitFor()
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    await toggle.click()
    await gateway.locator('[role=switch][aria-checked=false]').waitFor()
  })
  console.log(version, 'restart and native model switch passed')
  await web(browser, async page => {
    await button(page, /^Select model, current Native Doc/).waitFor({ timeout: 35000 })
    await picker(page)
    const docs = page.getByRole('menuitemradio', { name: /Native Doc/ })
    assert.equal(await docs.count(), 1)
    await page.getByRole('group', { name: /Personal/ }).getByRole('menuitemradio', { name: /Native Doc/ }).waitFor()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await settings(page)
    await button(page.locator('.ov-models'), 'Model picker').click()
    const view = page.locator('.ov-picker-view')
    await view.getByRole('combobox', { name: 'Filter models' }).selectOption('other')
    await view.getByRole('searchbox').fill('Work')
    await view.getByRole('switch', { name: 'Native Doc', checked: false }).click()
    await view.getByRole('combobox', { name: 'Filter models' }).selectOption('active')
    await view.getByRole('switch', { name: 'Native Doc', checked: true }).waitFor()
    await button(page.locator('.ov-models'), 'Model library').click()
    await closeSettings(page)
    await picker(page)
    assert.equal(await docs.count(), 2)
    await page.getByRole('group', { name: /Work/ }).getByRole('menuitemradio', { name: /Native Doc/ }).waitFor()
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await accountSwitch(page, home, true)
    await accountSwitch(page, home, false)
    await settings(page)
    await page.locator('[data-brand=open-design]').click()
    const gateway = page.locator('[data-service=open-design]')
    await gateway.getByText('Design test', { exact: true }).waitFor()
    await gateway.locator('[role=switch][aria-checked=false]').click()
    await gateway.locator('[role=switch][aria-checked=false]').waitFor({ state: 'detached' })
    await closeSettings(page)
  })
  console.log(version, 'account registration, restart, selection and credentials passed')
  cli('plugin', '--profile', 'web', 'remove', manifest.name)
  assert(!config().includes(manifest.name))
  assert(!readFileSync(path.join(home, 'profiles/web/cordis.patch.yml'), 'utf8').includes(manifest.name))
  await web(browser, async page => {
    await button(page, /^Select model, current Native Doc/).waitFor({ timeout: 35000 })
    await button(page, 'Account menu').click()
    await page.getByRole('menuitem', {name: 'Settings', exact: true}).click()
    await button(page, 'General').waitFor()
    assert.equal(await page.locator('.ov-appearance, html:is([data-ov-skin],[data-ov-square])').count(), 0)
    assert.equal(await button(page, 'OpenVulcan').count(), 0)
    await button(page, 'Models').click()
    await button(page, 'Add model provider').waitFor()
    await button(page, /^Edit Native Fixture/).waitFor()
    assert.equal(await page.locator('.ov-models').count(), 0)
  })
  console.log(version, 'uninstalled')
}

const browser = await chromium.launch({ headless: true })
const results = {}
try {
  for (const version of targets) {
    try {
      await check(version, browser)
      results[version] = 'pass'
    } catch (error) {
      results[version] = 'fail'
      console.error(version, error.message)
      process.exitCode = 1
    }
    writeFileSync(path.join(run, 'results.json'), JSON.stringify({ sha256, results }, null, 2))
  }
} finally {
  await browser.close()
}
