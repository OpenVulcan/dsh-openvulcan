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
  await page.getByText('Settings', { exact: true }).click()
  assert.equal(await button(page, 'OpenVulcan').count(), 0)
  await button(page, 'Models').click()
  const panel = page.locator('[data-shortcut-modal=settings]')
  await panel.locator('[data-brand=openai]').waitFor()
  const size = await panel.boundingBox()
  assert.equal(size.width, page.viewportSize().width)
  assert.equal(size.height, page.viewportSize().height)
  await panel.locator('[data-brand=openai]').click()
  assert.equal(await panel.locator('.ov-models').count(), 1)
  assert.equal(await button(page, 'Add model provider').count(), 0)
}

async function closeSettings(page) {
  await page.getByLabel('Settings', { exact: true }).getByRole('button', { name: 'Close', exact: true }).click()
}

async function picker(page) {
  await modelButton(page).click()
  const submenu = page.getByText('Model', { exact: true })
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
  const panel = page.locator('[data-shortcut-modal=settings]')
  for (const top of [40, 0]) {
    await panel.evaluate((el, height) => {
      el.style.setProperty('--dsh-frame-chrome-top', height + 'px')
      el.style.setProperty('--dsh-frame-overlay-top', height + 20 + 'px')
    }, top)
    const box = await panel.boundingBox()
    assert.equal(box.y, top)
    assert.equal(box.height, page.viewportSize().height - top)
  }
  await panel.evaluate(el => {
    el.style.removeProperty('--dsh-frame-chrome-top')
    el.style.removeProperty('--dsh-frame-overlay-top')
  })
  assert.deepEqual(await library.locator('[data-entry]').evaluateAll(es => es.map(e => e.dataset.entry)), ['openai-codex'])
  assert.equal(await library.locator('[data-brand=anthropic]').count(), 0)
  await library.locator('[data-entry=openai-codex]').click()
  await button(library, 'Refresh').waitFor()
  const meters = library.locator('meter')
  await meters.nth(2).waitFor()
  assert.deepEqual(await meters.evaluateAll(items => items.map(m => m.value)), [77, 42, 0])
  assert.equal(await library.getByText(/Resets/).count(), 2)
  assert(!(await library.innerText()).includes('fixture-codex'))
  await page.screenshot({ path: path.join(home, 'usage.png') })
  await library.locator('[data-brand=minimax]').click()
  await library.locator('[data-usage=minimax-cn] meter').first().waitFor()
  assert.deepEqual(await meters.evaluateAll(items => items.map(m => m.value)), [74, 65])
  await library.locator('[data-brand=openai]').click()
  const dialog = page.locator('dialog.ov-modal')
  await button(library, 'Add provider').click()
  await dialog.locator('[data-add=anthropic]').waitFor()
  assert.equal(await dialog.locator('[data-add=openai-codex]').count(), 0)
  await dialog.getByRole('searchbox').fill('anthropic')
  assert.equal(await dialog.locator('[data-add=anthropic]').count(), 1)
  assert.equal(await dialog.locator('[data-add=openai]').count(), 0)
  await dialog.locator('[data-add=anthropic]').click()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await library.waitFor()
  assert.equal(await library.locator('[data-brand=anthropic]').count(), 0)
  await button(library, 'Add provider').click()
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

async function checkDock(page, home) {
  await page.getByRole('menuitemradio', { name: /^MiniMax-M2\.7(?!-)/ }).first().click()
  await page.keyboard.press('Escape')
  const input = page.locator('[contenteditable=true]').first()
  await input.fill('Keep this unsent draft')
  const dock = page.locator('[data-ov-route=minimax-cn]')
  await dock.locator('meter').waitFor()
  assert.equal(await dock.locator('meter').evaluate(m => m.value), 65)
  await page.screenshot({ path: path.join(home, 'dock.png') })
  await dock.click()
  await page.locator('[data-service=minimax-cn] .ov-quota meter').first().waitFor()
  await page.screenshot({ path: path.join(home, 'minimax.png') })
  await button(page, 'Back to chat').click()
  await page.locator('.ov-models').waitFor({ state: 'detached' })
  assert.equal(await input.innerText(), 'Keep this unsent draft')
  await input.fill('')
  await modelButton(page).click()
  await page.getByRole('menuitem', { name: 'Manage models', exact: true }).click()
  await page.locator('[data-service=minimax-cn] .ov-current').waitFor()
  await button(page, 'Back to chat').click()
  await picker(page)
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
  for (const file of ['lib/client.js', 'lib/index.js']) {
    assert.deepEqual(readFileSync(path.join(home, 'profiles/web/node_modules', manifest.name, file)),
      readFileSync(path.join('dist/package', file)))
  }
  console.log(version, 'installed')
  await web(browser, async page => {
    await button(page, 'Continue').click({ timeout: 35000 })
    await settings(page)
    await checkTheme(page, home, path.join(base, version))
    await checkUsage(page, home)
    await createNativeProvider(page)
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
    await settings(page)
    await mediaSelection(page, home, 'disable')
    await page.getByLabel('Settings', { exact: true }).getByRole('button', { name: 'Close', exact: true }).click()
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
    await page.getByLabel('Settings', { exact: true }).getByRole('button', { name: 'Close', exact: true }).click()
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
    await modal.locator('[data-add=open-design]').click()
    await modal.locator('form input:not([type=password])').fill('Design test')
    await modal.locator('form input[type=password]').fill('fixture-design-key')
    await modal.locator('button[type=submit]').click()
    await modal.waitFor({ state: 'detached' })
    const gateway = library.locator('[data-service=open-design]')
    await gateway.getByText('Design test', { exact: true }).waitFor()
    assert.equal(await gateway.locator('.ov-quota').count(), 0)
    const toggle = gateway.getByRole('switch').first()
    await toggle.waitFor()
    assert.equal(await toggle.getAttribute('aria-checked'), 'true')
    await toggle.click()
    await gateway.locator('[role=switch][aria-checked=false]').waitFor()
  })
  console.log(version, 'restart and native model switch passed')
  await web(browser, async page => {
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
    await page.getByText('Settings', { exact: true }).click()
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
