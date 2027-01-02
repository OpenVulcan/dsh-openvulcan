import assert from 'node:assert/strict'
import { spawn, execFileSync, execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { stripVTControlCharacters } from 'node:util'
import { chromium } from 'playwright-core'
import { login, enable, chat, disconnect, checkPicker, checkDisabled } from './plan-check.mjs'
import { accountSwitch, createNativeProvider, checkNativeProvider, checkRestoredWindow, mediaSelection } from './library-check.mjs'
import { fixtureKey } from '../tests/images-upstream.mjs'
import { checkSkills } from './skills-check.mjs'
import { checkComponentIcons } from './component-icons-check.mjs'
import { checkEnvironment } from './environment-check.mjs'
import { archive as archiveName, runtimeName } from './package-names.mjs'
import { versions } from './versions.mjs'
import { dynamic } from './dynamic-check.mjs'
import { checkLocaleUpgrade } from './locale-upgrade-check.mjs'
import { checkDesktopWorkspace, checkTheme, restoreTheme } from './theme-check.mjs'
import { checkUsage as checkUsagePage } from './usage-check.mjs'
import { checkQwen } from './qwen-check.mjs'
import { checkPackages } from './packages-check.mjs'
import { checkUpdates } from './update-check.mjs'
import { checkNotifications } from './notifications-check.mjs'
import { checkOptimization } from './optimization-check.mjs'
import { checkGit } from './git-check.mjs'
import { checkArchive } from './archive-check.mjs'

const environmentOnly = process.argv.includes('--environment')
const skillsOnly = process.argv.includes('--skills')
const iconsOnly = process.argv.includes('--icons')
const optimizationOnly = process.argv.includes('--optimization')
import { checkCollaboration } from './collaboration-check.mjs'
const collabOnly = process.argv.includes('--collaboration')
const lifecycleOnly = process.argv.includes('--lifecycle')
const gitOnly = process.argv.includes('--git')
const archiveOnly = process.argv.includes('--archive')
import { checkDetection, detectionProvider } from './detection-check.mjs'
import { resources as dubiasFiles } from './sync-dubias.mjs'
const detectionOnly = process.argv.includes('--detection')
const usageOnly = process.argv.includes('--usage')
const notificationsOnly = process.argv.includes('--notifications')
const qwenOnly = process.argv.includes('--qwen')
const packagesOnly = process.argv.includes('--packages')
const updatesOnly = process.argv.includes('--updates')
const themeOnly = process.argv.includes('--theme')
const contractsOnly = process.argv.includes('--contracts')
const args = process.argv.slice(2)
const tests = contractsOnly ? args.filter(arg => /^tests\/[\w.-]+\.test\.(?:ts|mjs)$/.test(arg)) : []
const selected = args.filter(arg => !tests.includes(arg) && !arg.startsWith('--'))
const modes = args.filter(arg => arg.startsWith('--'))
assert(modes.length <= 1 && modes.every(mode =>
  ['--detection', '--git', '--environment', '--skills', '--icons', '--qwen', '--packages', '--usage', '--optimization', '--collaboration', '--archive', '--notifications', '--updates', '--theme', '--contracts', '--lifecycle'].includes(mode)),
  'Choose one supported check')
const targets = selected.length ? selected : versions
const manifest = JSON.parse(readFileSync('packages/openvulcan/package.json'))
// Keep the default at the build baseline. A focused check may name a newer
// exact host version, including pre-releases accepted by DSH's own loader.
// 默认只跑开发基线，按需指定一次宿主版本，预发布范围与 DSH 保持一致。
const semver = createRequire(new URL('../packages/openvulcan/package.json', import.meta.url))('semver')
assert(targets.every(v => semver.valid(v) === v && semver.satisfies(v, manifest.engines.dsh, { includePrerelease: true })),
  'Expected an exact compatible DSH version')
const filename = archiveName(manifest)
const output = skillsOnly && process.env.OV_OFFLINE_SKILLS === '1' ? 'dist/local/embedded' : 'dist'
const archive = path.resolve(output, filename)
const sha256 = contractsOnly ? undefined : createHash('sha256').update(readFileSync(archive)).digest('hex')
const base = path.resolve('.matrix')
mkdirSync(base, { recursive: true })
// Run outside the source tree so Node cannot see development-only dependencies.
// 在源码树外安装，避免宿主从开发目录误加载依赖。
// Workspace-write PTC calls and Git tasks both need DSH's per-user sandbox grants.
// Windows 沙箱需要能为工作区写入模式的 PTC 和 Git 任务设置临时目录权限。
const userTemp = (collabOnly || !modes.length) && process.platform === 'win32' && process.env.LOCALAPPDATA
const temp = userTemp
  ? path.join(process.env.LOCALAPPDATA, 'Temp') : tmpdir()
const run = mkdtempSync(path.join(temp, 'dsh-openvulcan-'))
const node = process.env.MATRIX_NODE || process.execPath
console.log('Run:', run)
if (sha256) console.log('SHA256:', sha256)

function environment(home) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^DSH_|^DEEPSEEK_|^npm_|(?:KEY|SECRET|TOKEN|PASSWORD)$/i.test(key)))
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') ?? 'PATH'
  env[pathKey] = path.dirname(node) + path.delimiter + env[pathKey]
  return { ...env, ...(userTemp && { TEMP: temp, TMP: temp }), VULCANSKILLS_HOME: path.join(home, 'vulcan-skills'), OPENAI_API_KEY: fixtureKey, DSH_HOME: home, DSH_AGENTS_HOME: path.join(home, 'agents'), DSH_TELEMETRY_MODE: 'DISABLED' }
}

function harness(version) {
  const home = path.join(run, version)
  mkdirSync(home)
  writeFileSync(path.join(home, '.credentials.yaml'), JSON.stringify({ version: 1, records: {
    ...(detectionOnly && { 'llm-pi-ai/ov-vision': { kind: 'api-key', key: 'fixture-vision' } }),
    ...(qwenOnly && { 'llm-pi-ai/qwen-token-plan-individual-cn': { kind: 'api-key', key: 'fixture-cn-personal' } }),
    'llm-pi-ai/minimax-cn': { kind: 'api-key', key: 'fixture-mini-cn' },
    'llm-pi-ai/openai-codex': { kind: 'grant', payload: {
      type: 'oauth', access: 'fixture-codex-access', refresh: 'fixture-rotate',
      accountId: 'fixture-codex-id', expires: Date.now() + 3600000,
    } },
  } }))
  // DSH_HOME isolates settings, but Windows otherwise still uses the real Documents folder.
  // 只设 DSH_HOME 不会隔离 Windows 文档目录，还要指定首次创建工作区的位置。
  writeFileSync(path.join(home, 'cordis.patch.yml'), JSON.stringify([
    { id: 'llm-pi-ai', config: { providers: { 'openai-codex': {}, 'minimax-cn': {},
      ...(detectionOnly && { 'ov-vision': detectionProvider }),
      ...(qwenOnly && { 'qwen-token-plan-individual-cn': {} }) } } },
    { id: 'workspace-controller', config: { documentsDirectory: home } },
    ...(collabOnly ? [{insert:[{id:'worktree',name:'@deepseek-ai/dsh-experimental-worktree'}]}] : []),
  ]))
  const dir = path.join(base, version)
  mkdirSync(dir, { recursive: true })
  const pkg = path.join(dir, 'node_modules/@deepseek-ai/dsh')
  const bin = path.join(pkg, 'lib/bin.js')
  // A second install changes the ctime of a shared hard link. DSH watches
  // that timestamp and would reload another profile mid-interaction.
  // 并行安装会改变硬链接的 ctime，触发其他宿主在操作途中热重载。
  const options = { env: { ...environment(home), ...(detectionOnly && { XDG_CACHE_HOME: home }), pnpm_config_package_import_method: 'copy', ...(gitOnly && {GIT_TRACE2_EVENT: path.join(home,'git-trace.jsonl')}) }, cwd: home, windowsHide: true }
  if (!existsSync(bin)) {
    execSync('npm install --prefer-online --no-audit --no-fund --prefix . @deepseek-ai/dsh@' + version,
      { ...options, cwd: dir, stdio: 'inherit' })
  }
  assert.equal(JSON.parse(readFileSync(path.join(pkg, 'package.json'))).version, version)
  function cli(...args) {
    return execFileSync(node, [bin, ...args], { ...options, encoding: 'utf8', timeout: 90000 })
  }

  async function web(browser, test) {
    const probe = lifecycleOnly ? ['--expose-gc', '--import', new URL('./lifecycle-probe.mjs', import.meta.url).href] : []
    if (detectionOnly) probe.push('--import', new URL('../tests/detection-upstream.mjs', import.meta.url).href)
    const host = spawn(node, ['--import', new URL('../tests/plan-upstream.mjs', import.meta.url).href, ...probe, bin, 'web', '--host', '127.0.0.1', '--port', '0', '--no-open'], options)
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
        ...errors, err.stack ?? err.message].join('\n').replace(/http\S+|[\w-]{40,}/g, '[redacted]')
      throw new Error(summary)
    } finally {
      await context.close()
      host.kill()
      await exited
    }
  }
  return { cli, web, home }
}

// Resolve imports from the selected host first, keeping the development lockfile intact.
// 在目标宿主下单独解析源码和测试的依赖，不替换工作区的开发基线。
function checkContracts(version, home) {
  const host = path.join(base, version)
  const { devDependencies } = JSON.parse(readFileSync('package.json'))
  for (const name of Object.keys(devDependencies)) {
    if (!/^@(?:deepseek-ai|earendil-works)\//.test(name)) continue
    assert(existsSync(path.join(host, 'node_modules', name, 'package.json')), 'Missing target host dependency: ' + name)
  }
  const cwd = mkdtempSync(path.join(host, 'contracts-'))
  try {
    for (const entry of ['packages', 'scripts', 'tests', 'tsconfig.json', 'package.json']) {
      cpSync(entry, path.join(cwd, entry), {
        recursive: true,
        filter: file => path.basename(file) !== 'node_modules' && file !== path.join('packages', 'openvulcan', 'lib'),
      })
    }
    const options = { cwd, env: environment(home), windowsHide: true, stdio: 'inherit' }
    execFileSync(node, [path.resolve('node_modules/typescript/bin/tsc'), '--noEmit'], options)
    console.log(version, 'host SDK type check passed')
    if (tests.length) execFileSync(node, ['--import', 'tsx', '--test', ...tests], options)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

function button(page, name) {
  return page.getByRole('button', { name, exact: typeof name === 'string' })
}
const modelButton = page => button(page, /^Select model/)

async function settings(page) {
  await button(page, 'Account menu').click()
  await page.locator('[role=menuitem] [data-ov-feedback=DSH]').waitFor()
  assert.equal(await page.locator('[data-ov-feedback-row] [data-ov-feedback=OpenVulcan]').count(), 1)
  await page.getByRole('menuitem', {name: 'Settings', exact: true}).click()
  assert.equal(await button(page, 'OpenVulcan').count(), 0)
  await button(page, 'Models').click()
  const panel = page.locator('[data-global-panel] [data-ov-settings]')
  await panel.locator('[data-brand=openai]').waitFor()
  assert.equal(await page.locator('[data-shortcut-modal=settings], #root[inert]').count(), 0)
  assert.equal(await button(page, 'Back to chat').count(), 1)
  const size = await panel.boundingBox()
  const themed = await page.locator('html[data-ov-skin]').count() > 0
  assert.equal(await page.locator('[data-ov-workspace-bar]').count(), Number(themed))
  const rail = themed ? await page.locator('[data-ov-rail]').boundingBox() : null
  const footer = await page.locator('[data-shell-bottom]:visible').evaluateAll(els => els[0]?.getBoundingClientRect().height ?? 0)
  assert.equal(size.x, rail?.width ?? 0)
  assert.equal(size.x + size.width, page.viewportSize().width)
  assert.equal(size.y, themed ? 40 : 0)
  assert.equal(size.height + size.y + footer, page.viewportSize().height)
  await panel.locator('[data-brand=openai]').click()
  assert.equal(await panel.locator('.ov-models').count(), 1)
  assert.equal(await button(page, 'Add model provider').count(), 0)
}

async function closeSettings(page) {
  await button(page, 'Back to chat').click()
  await page.locator('[data-ov-settings]').waitFor({ state: 'detached' })
}

async function checkDeviceAccount(page, home, label, state, provider = 'minimax') {
  const directory = await page.evaluate(async () => {
    const response = await fetch('/api/openvulcan/accounts', {
      method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'status' }),
    })
    return response.json()
  })
  const rows = directory.accounts.filter(row => row.provider === provider && row.label === label)
  assert.equal(rows.length, state === 'saved' ? 1 : 0)
  assert.equal(readFileSync(path.join(home, '.credentials.yaml'), 'utf8').includes(label), state === 'saved')
  if (state === 'saved') assert.equal(rows[0].ready, true)
  if (state === 'pending') assert.deepEqual(directory.challenge?.addition, { provider, label })
  else assert.equal(directory.challenge, undefined)
  if (state === 'saved' && provider === 'minimax') {
    const ids = await page.evaluate(async id => {
      const response = await fetch('/api/openvulcan/models/details', {
        method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'library' }),
      })
      return (await response.json()).find(group => group.id === id)?.models.map(model => model.id)
    }, rows[0].id)
    assert(ids?.length, 'Missing device account in the manager')
    assert(!ids.includes('MiniMax-M3'), 'The native catalog still exposes M3 for a subscription')
    console.log('MiniMax subscription retirement verified through the manager')
  }
}

async function checkDesignLogin(page, home) {
  const provider = 'open-design-account'
  const label = 'Device design'
  const modal = page.locator('dialog.ov-modal')
  const open = async () => {
    await button(page.locator('[data-service=open-design]'), 'Add entry').click()
    await modal.locator('[data-add=open-design-account]').click()
    await modal.getByLabel('Account name').fill(label)
  }
  const start = async () => {
    await button(modal, 'Continue').click()
    await modal.getByText('OV-DESIGN', { exact: true }).waitFor()
    assert.match(await modal.locator('a').getAttribute('href'), /^https:\/\/open-design\.ai\/cloud\/cli\/activate\?/)
    await checkDeviceAccount(page, home, label, 'pending', provider)
    assert.equal(await page.locator('[data-account]').filter({ hasText: label }).count(), 0)
  }
  await open()
  await start()
  await button(modal, 'Cancel').click()
  await modal.waitFor({ state: 'hidden' })
  await checkDeviceAccount(page, home, label, 'cancelled', provider)
  await open()
  await start()
  await modal.getByRole('alert').waitFor()
  await checkDeviceAccount(page, home, label, 'denied', provider)
  await start()
  await modal.waitFor({ state: 'hidden' })
  await checkDeviceAccount(page, home, label, 'saved', provider)
  const usage = page.locator('[data-service=open-design-account] [data-account]').filter({ hasText: label }).locator('.vk-ms-usage')
  await usage.getByRole('progressbar').first().waitFor()
  assert.doesNotMatch(await usage.evaluate(n => n.outerHTML), /model_limit_policy_/)
  assert.match(await usage.innerText(), /1\.00 USD/)
  assert.deepEqual(await usage.locator('.vk-usage-value').allTextContents(), ['remaining 99.04%', 'remaining 86.91%'])
  await page.screenshot({ path: path.join(home, 'design-usage.png') })
  console.log('OpenDesign sign-in, cancellation, denial and retry passed')
}

async function checkTokenRhythm(page, home) {
  const library = page.locator('.ov-models')
  const modal = page.locator('dialog.ov-modal')
  await button(library, 'Add provider').click()
  const family = modal.locator('[data-family=tokenrhythm]')
  await family.locator('img').waitFor()
  await family.click()
  await modal.locator('[data-add=tokenrhythm]').click()
  await modal.locator('form input:not([type=password])').fill('Rhythm test')
  await modal.locator('form input[type=password]').fill('fixture-rhythm-key')
  await modal.locator('button[type=submit]').click()
  await modal.waitFor({ state: 'detached' })
  const service = library.locator('[data-service=tokenrhythm]')
  await service.locator('a[href="https://tokenrhythm.studio/account/recharge"]').waitFor()
  await service.locator('.ov-catalog-rows').getByRole('switch', { checked: true }).first().waitFor()
  assert.equal(await service.locator('[data-media-entry]').count(), 0)
  await page.screenshot({ path: path.join(home, 'tokenrhythm.png') })
  await button(library, 'Multimodal models').click()
  const media = library.locator('.ov-media')
  for (const action of ['image_gen', 'video_gen']) {
    await media.locator('[data-media-node="' + action + '"]').click()
    const active = media.locator('[data-media-view="' + action + '"] [data-provider=tokenrhythm]')
    await active.getByRole('checkbox', { checked: false }).first().waitFor()
    assert.equal(await active.locator('[data-connect]').count(), 0)
  }
  await page.screenshot({ path: path.join(home, 'rhythm-video.png') })
  await button(library, 'Model library').click()
  await library.locator('[data-brand=tokenrhythm]').waitFor()
  console.log('Token Rhythm gateway and signed image/video routes passed')
}

async function checkWebProviders(page, home) {
  await settings(page)
  const media = page.locator('.ov-media')
  const dialog = page.locator('dialog.ov-modal')
  const open = async id => {
    await media.locator('[data-media-node=' + id + ']').click()
    await media.locator('[data-media-view=' + id + ']').waitFor()
  }
  await button(page, 'Multimodal models').click()
  await open('search')
  await media.locator('[data-media-list=support]').click()
  const add = media.locator('[data-connect=minimax]').first()
  const challenge = dialog.getByText('OV-FIXTURE', { exact: true })
  const start = async () => {
    await add.click()
    await button(dialog, 'Sign in with MiniMax').click()
    await dialog.getByLabel('Account name').fill('Device fixture')
    await dialog.locator('button[type=submit]').click()
    await challenge.waitFor()
    await checkDeviceAccount(page, home, 'Device fixture', 'pending')
    assert.equal(await dialog.locator('a').getAttribute('href'), 'https://platform.minimax.io/test')
  }
  await start()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await add.click()
  await challenge.waitFor()
  await button(dialog, 'Cancel').click()
  await dialog.waitFor({ state: 'hidden' })
  await checkDeviceAccount(page, home, 'Device fixture', 'cancelled')
  await start()
  await page.screenshot({ path: path.join(home, 'media-device-login.png') })
  await dialog.waitFor({ state: 'hidden' })
  await checkDeviceAccount(page, home, 'Device fixture', 'saved')
  await add.waitFor({ state: 'detached' })

  await open('video_gen')
  await media.locator('[data-media-list=available]').click()
  const hailuo = media.locator('[data-provider=minimax][data-model="MiniMax-Hailuo-2.3"]')
  await hailuo.getByText('Plan', { exact: true }).waitFor()
  await hailuo.getByRole('checkbox', { checked: false }).waitFor()
  await page.screenshot({ path: path.join(home, 'minimax-plan-video.png') })

  await open('transcribe')
  await media.locator('[data-media-list=support]').click()
  const step = media.locator('[data-provider=stepfun-plan-cn]').first()
  await step.locator('[data-connect]').click()
  await button(dialog, 'Sign in with Step Plan').click()
  await dialog.getByLabel('Account name').fill('Plan fixture')
  await dialog.locator('button[type=submit]').click()
  await dialog.locator('a[href="https://platform.stepfun.com/cli-login-remote?flow_id=ov-plan"]').waitFor()
  await checkDeviceAccount(page, home, 'Plan fixture', 'pending', 'stepfun-plan-cn')
  await dialog.waitFor({ state: 'hidden' })
  await checkDeviceAccount(page, home, 'Plan fixture', 'saved', 'stepfun-plan-cn')
  await step.locator('[data-connect]').waitFor({ state: 'detached' })
  await media.locator('[data-media-list=available]').click()
  for (const action of ['transcribe', 'speech']) {
    await open(action)
    await step.getByRole('checkbox', { checked: false }).waitFor()
    const choice = media.locator('#ov-voice-provider')
    if (await choice.count()) {
      const before = await choice.inputValue()
      const option = choice.locator('option[value^="openvulcan/stepfun-plan-cn/"]').first()
      await option.waitFor({ state: 'attached' })
      const id = await option.getAttribute('value')
      await choice.selectOption(id)
      await step.getByText('Default model', { exact: true }).waitFor()
      await step.getByRole('checkbox', { checked: false }).waitFor()
      await choice.and(page.locator(':enabled')).waitFor()
      await choice.selectOption(before)
      await step.locator('input:enabled').waitFor()
      console.log('Step native choice restored', action)
    }
  }
  await open('audio_read')
  const planAudio = media.locator('[data-provider=stepfun-plan-cn][data-model="stepaudio-2.5-chat"]')
  await planAudio.getByRole('checkbox', { checked: false }).waitFor()
  assert.equal(await media.getByRole('switch').count(), 0)
  const preferred = 'stepfun-plan-cn/media/audio_read/stepaudio-2.5-chat'
  await media.locator('#ov-preferred-model').selectOption(preferred)
  await planAudio.getByText('Default model', { exact: true }).waitFor()
  assert.equal(await media.locator('[data-connect]').count(), 0)
  await media.locator('[data-media-list=support]').click()
  await media.locator('[data-connect=stepfun-cn]').first().waitFor()
  await button(page, 'Model library').click()
  await page.locator('[data-brand=stepfun]').click()
  const entry = page.locator('article[data-service=stepfun-plan-cn] .ov-entry-media')
  const credit = page.locator('[data-usage=stepfun-plan-cn] .vk-usage-row')
  await credit.locator('.vk-usage-value').waitFor()
  assert.equal(await credit.locator('.vk-usage-value').textContent(), '7513.09M/8000M')
  assert((await credit.getAttribute('title')).includes('7513088983 / 8000000000'))
  const heading = entry.locator('.ov-entry-media-heading[aria-expanded=false]')
  await heading.waitFor()
  assert.equal(await entry.locator('[data-media-entry]').count(), 0)
  await entry.screenshot({ path: path.join(home, 'step-media-collapsed.png') })
  await heading.click()
  const audio = entry.locator('[data-media-entry="' + preferred + '"]')
  await audio.click()
  await planAudio.waitFor()
  assert.equal(await media.locator('#ov-preferred-model').inputValue(), preferred)
  await page.screenshot({ path: path.join(home, 'step-audio.png') })
  await media.locator('#ov-preferred-model').selectOption('')
  await planAudio.getByText('Default model', { exact: true }).waitFor({ state: 'detached' })
  await open('search')
  await media.locator('[data-media-list=support]').click()
  await media.locator('[data-connect=tavily]').click()
  await dialog.getByLabel('Account name').fill('Web fixture')
  await dialog.locator('input[type=password]').fill('tvly-fixture')
  await dialog.locator('button[type=submit]').click()
  await dialog.waitFor({ state: 'hidden' })
  const web = id => media.locator('#ov-' + id + 'Provider')
  const native = id => page.locator('#plugin-config-web-' + id + '-provider')
  const names = { search: 'Tavily Search · Web fixture', fetch: 'Tavily Extract · Web fixture' }
  await media.locator('[data-media-list=available]').click()
  const row = media.locator('[data-provider=tavily]')
  for (const id of ['search', 'fetch']) {
    await open(id)
    await row.waitFor()
    assert.equal(await row.getByRole('checkbox').count(), 0)
    await web(id).selectOption({ label: names[id] })
    await media.locator('.ov-web-provider img').waitFor()
    await web(id).and(page.locator(':enabled')).waitFor()
  }
  await closeSettings(page)
  await button(page, 'Plugins').click()
  await page.getByText('Web search and fetch', { exact: true }).first().click()
  await native('fetch').getByText(names.fetch, { exact: true }).waitFor()
  await page.screenshot({ path: path.join(home, 'native-web.png') })
  for (const id of ['search', 'fetch']) {
    assert.equal((await native(id).textContent()).trim(), names[id])
    await native(id).click()
    await page.getByText(id === 'search' ? 'DeepSeek Search API' : 'DeepSeek Fetch API', { exact: true }).last().click()
  }
  await button(page, 'Save').click()
  await button(page, 'Save').and(page.locator(':disabled')).waitFor()
  await page.keyboard.press('Control+Alt+,')
  await button(page, 'Models').click()
  await button(page, 'Multimodal models').click()
  for (const id of ['search', 'fetch']) {
    await open(id)
    assert.equal(await web(id).inputValue(), 'deepseek-' + id + '-api')
    await web(id).selectOption(id === 'search' ? '' : 'http')
    await media.locator('.ov-web-provider img').waitFor({ state: 'detached' })
    assert.equal(await row.getByRole('checkbox').count(), 0)
    await web(id).locator('option').filter({ hasText: names[id] }).waitFor({ state: 'attached' })
  }
  await open('image_gen')
  assert.equal(await media.locator('[data-provider=openai]').getByRole('checkbox', { checked: true }).count(), 0)
  await closeSettings(page)
  console.log('MiniMax and Step Plan login, automatic audio listing and default selection and bidirectional native web provider selection passed')
}

async function checkComponents(page) {
  const row = id => page.locator('[data-plugin-row$=":openvulcan-' + id + '"]')
  const toggle = async (id, enabled) => {
    await button(page, 'Plugins').click()
    if (!await row(id).isVisible()) await page.locator('[data-plugin-scroll-list]').getByText(/OpenVulcan/i).first().click()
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
  // Group settings survive plugin restarts without a sidebar launcher.
  // 项目分组不占用侧栏快捷入口，插件重启后保留显示偏好。
  const sidebar = page.locator('[data-slot=sidebar]')
  const shortcut = button(sidebar, 'Project groups')
  const groupSettings = button(page.locator('[data-ov-settings] > nav'), 'Project groups')
  const grouped = page.locator('[data-ov-group-choice=grouped]')
  const projected = sidebar.locator('[data-ov-pg-list=sidebar]')
  await button(page, 'General').click()
  await page.locator('.ov-appearance').waitFor()
  assert.equal(await grouped.count(), 0)
  await groupSettings.click()
  await page.locator('[data-ov-group-choice=native][aria-pressed=true]').waitFor()
  assert(await page.locator('[data-ov-groups-page] [data-pg-kind=group]').evaluate(el => el.draggable))
  await grouped.click()
  await page.locator('[data-ov-group-choice=grouped][aria-pressed=true]').waitFor()
  await closeSettings(page)
  const title = projected.locator('.ov-pg-toggle')
  await title.waitFor()
  assert(await title.evaluate(el => el.draggable))
  const workspace = projected.locator('[data-pg-key^="project:"]').first()
  await title.click()
  await workspace.waitFor({ state: 'hidden' })
  await title.click()
  await workspace.waitFor()
  assert.equal(await shortcut.count(), 0)
  await toggle('project-groups', false)
  await row('project-groups').locator('img').waitFor()
  await projected.waitFor({ state: 'detached' })
  await settings(page)
  assert.equal(await groupSettings.count(), 0)
  await closeSettings(page)
  await toggle('project-groups', true)
  await settings(page)
  await groupSettings.click()
  await page.locator('[data-ov-group-choice=grouped][aria-pressed=true]').waitFor()
  await page.locator('[data-ov-group-choice=native]').click()
  await page.locator('[data-ov-group-choice=native][aria-pressed=true]').waitFor()
  await closeSettings(page)
  assert.equal(await shortcut.count(), 0)
  assert.equal(await projected.count(), 0)
  await toggle('environment', false)
  await button(page.locator('[data-slot=sidebar]'), 'Environment variables').waitFor({ state: 'detached' })
  await settings(page)
  assert.equal(await button(page, 'Environment variables').count(), 0)
  await closeSettings(page)
  await toggle('environment', true)
  await button(page.locator('[data-slot=sidebar]'), 'Environment variables').waitFor()
  await toggle('model-manager', false)
  await nativeModels()
  assert.equal(await button(page.locator('[data-ov-settings] > nav'), 'Models').locator('.ov-settings-mark').count(), 0)
  await button(page.locator('[data-ov-settings]'), 'Environment variables').click()
  await page.locator('[data-ov-environment]').waitFor()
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
  assert.equal(await grouped.count(), 0)
  assert.equal(await page.locator('.ov-appearance, html[data-ov-skin], html[data-ov-square]').count(), 0)
  await groupSettings.click()
  await grouped.waitFor()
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
  const modes = await button(menu, /^(Agent presets|Session modes)$/).innerText()
  for (const label of [modes.trim(), 'Remote connection', 'General']) {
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

async function checkProviderOrder(page, restarted) {
  const rail = page.locator('.ov-library .vk-ms-rail nav')
  const openai = rail.locator('[data-brand=openai]')
  const mini = rail.locator('[data-brand=minimax]')
  await mini.waitFor()
  const ids = () => rail.locator('[data-brand]').evaluateAll(rows => rows.map(row => row.dataset.brand))
  const before = await ids()
  assert.equal(before.indexOf('minimax') < before.indexOf('openai'), restarted)
  const grip = mini.locator('.ov-provider-grip')
  await page.mouse.move(0, 0)
  assert(await grip.evaluate(el => getComputedStyle(el).cursor === 'grab' && Number(getComputedStyle(el).opacity) > 0))
  assert(await mini.evaluate(el => !el.draggable && getComputedStyle(el).cursor === 'default'))
  await grip.click()
  assert.equal(await openai.getAttribute('aria-pressed'), 'true')
  const box = await openai.boundingBox()
  const targetPosition = { x: box.width / 2, y: restarted ? box.height - 4 : 4 }
  await mini.dragTo(openai, { targetPosition })
  assert.deepEqual(await ids(), before)
  await grip.dragTo(openai, { targetPosition })
  await page.locator('.ov-models[aria-busy=false] .ov-library nav [data-brand=openai][aria-pressed=true]').waitFor()
  const after = await ids()
  assert.equal(after.indexOf('minimax') < after.indexOf('openai'), !restarted)
  assert.deepEqual(after.filter(id => id !== 'minimax'), before.filter(id => id !== 'minimax'))
  assert.equal(await page.locator('.ov-provider-preview').count(), 0)
  const reset = button(page, 'Restore default order')
  await reset.waitFor()
  if (restarted) {
    await reset.click()
    await reset.waitFor({ state: 'detached' })
    await rail.locator('[data-brand=openai][aria-pressed=true]').waitFor()
  }
  console.log('Provider drag order and selection passed', restarted ? 'after restart' : 'before restart')
}

async function checkUsage(page, home) {
  const library = page.locator('.ov-library')
  const layout = await library.boundingBox()
  assert(layout.width >= (await page.locator('.ov-settings-pane').boundingBox()).width - 60, 'model library does not fill the settings pane: ' + layout.width)
  const panel = page.locator('[data-global-panel] [data-ov-settings]')
  await panel.evaluate(el => {
    document.documentElement.setAttribute('data-windows-titlebar', '')
    document.documentElement.style.setProperty('--dsh-windows-titlebar-height', '40px')
    // Mirror the preload's menu host and shadow defaults without invoking Electron.
    // 模拟预加载脚本的原生菜单宿主和默认定位，不调用窗口接口。
    const menu = document.createElement('div')
    menu.dataset.windowsMenu = ''
    menu.attachShadow({ mode: 'open' }).innerHTML =
      '<style>:host {position:fixed;top:0;left:48px}</style><button>App</button><button>Edit</button>'
    document.body.append(menu)
  })
  const box = await panel.boundingBox()
  const native = await page.locator('[data-windows-menu]').boundingBox()
  const reserved = page.viewportSize().width - native.x - native.width
  assert(native.y === 0 && native.height === box.y && reserved >= 138 && reserved < 154)
  assert.equal(await page.locator('[data-ov-web-menu]:visible').count(), 0)
  assert.equal(await panel.locator('.ov-settings-pane').evaluate(el => getComputedStyle(el).borderTopLeftRadius), '0px')
  assert.equal(box.y, 40)
  assert.equal(box.y + box.height, (await page.locator('[data-ov-status]').boundingBox()).y)
  await panel.evaluate(() => {
    document.querySelector('[data-windows-menu]').remove()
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
  const balance = library.locator('.vk-ms-usage-facts .ov-balance')
  assert.match(await balance.innerText(), /12\.34/)
  assert(await balance.evaluate(el => getComputedStyle(el).fontSize === getComputedStyle(el.parentElement).fontSize))
  await page.screenshot({ path: path.join(home, 'usage.png') })
  await library.locator('[data-brand=minimax]').click()
  await library.locator('[data-usage=minimax-cn] [role=progressbar]').first().waitFor()
  assert.deepEqual(await meters.evaluateAll(items => items.map(m => Number(m.getAttribute('aria-valuenow')))), [74, 65])
  assert(await meters.evaluateAll(items => items.every(m => m.querySelectorAll('i').length === 20)))
  const card = library.locator('[data-account=minimax-cn]')
  assert.equal(await card.locator('.vk-ms-usage-facts').count(), 0)
  assert(await card.evaluate(el => el.clientWidth <= 400 && el.clientWidth < el.parentElement.clientWidth))
  await page.screenshot({ path: path.join(home, 'minimax.png') })
  await button(library, 'Add entry').click()
  const mini = page.locator('dialog.ov-modal')
  assert.equal(await mini.locator('[data-add=minimax-cn]').count(), 0)
  await mini.locator('[data-add=minimax]').click()
  await button(mini, 'Sign in with MiniMax').click()
  await mini.getByLabel('Account name').fill('Token plan test')
  await button(mini, 'Continue').click()
  await mini.getByText('OV-FIXTURE').waitFor()
  await checkDeviceAccount(page, home, 'Token plan test', 'pending')
  assert.equal(await library.locator('[data-service=minimax]').count(), 0)
  assert.equal(await mini.getByRole('link').getAttribute('href'), 'https://platform.minimax.io/test')
  await page.screenshot({ path: path.join(home, 'device.png') })
  await mini.waitFor({ state: 'hidden' })
  await checkDeviceAccount(page, home, 'Token plan test', 'saved')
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
  await button(dialog, 'Advanced settings').click()
  await button(dialog, 'Add provider').click()
  await library.locator('[data-entry=openai]').click()
  assert.equal(await library.locator('.ov-quota').count(), 0)
  await button(library, 'Provider settings').click()
  await button(dialog, 'Remove provider').click()
  await button(dialog, 'Remove provider').click()
  await library.locator('[data-entry=openai]').waitFor({ state: 'detached' })
  await library.locator('[data-entry=openai-codex]').waitFor()
  await button(tabs, 'Compaction threshold').click()
  const presets = page.locator('.ov-threshold-settings')
  await presets.locator('[data-remove-node="200000"]').waitFor()
  assert.deepEqual(await presets.locator('[data-remove-node]').evaluateAll(nodes => nodes.map(n => Number(n.dataset.removeNode))),
    [200000, 256000, 272000, 373000, 500000, 1000000])
  await button(tabs, 'Model library').click()
  await checkGoRemoval(library, dialog)
  await library.locator('[data-brand=openai]').click()
}

async function checkGoRemoval(library, dialog) {
  await button(library, 'Add provider').click()
  await dialog.locator('[data-family=opencode]').click()
  await dialog.locator('[data-add=opencode-go]').click()
  await button(dialog, 'Advanced settings').click()
  await dialog.getByLabel('API key', { exact: true }).fill('go-synthetic-fixture')
  await button(dialog, 'Add provider').click()
  const go = library.locator('[data-service=opencode-go]')
  const original = go.locator('[data-account=opencode-go]')
  await original.locator('.vk-ms-usage-facts').waitFor()
  await original.locator('.vk-ms-status[data-state=warn]').waitFor()
  assert.deepEqual(await original.locator('.vk-usage-value').allTextContents(),
    ['12.00 / 12.00 USD', '2.81 / 30.00 USD', '0.00 / 60.00 USD'])
  assert.match(await original.locator('.vk-usage-row').nth(1).getAttribute('title'), /2\.80994921/)
  assert.equal(await go.locator('[data-entry]').count(), 1)
  await button(go, 'Add account').click()
  await dialog.getByLabel('Account name').fill('Go Extra')
  await dialog.getByLabel('API key', { exact: true }).fill('go-synthetic-extra')
  await dialog.locator('button[type=submit]').click()
  const extra = go.locator('[data-account]').filter({ hasText: 'Go Extra' })
  await extra.locator('.vk-ms-usage-facts').waitFor()
  const id = await extra.getAttribute('data-account')
  for (const choice of ['Cancel', 'Remove account']) {
    await button(original, 'Account actions').click()
    await original.getByRole('menuitem', { name: 'Delete credential', exact: true }).waitFor()
    await original.getByRole('menuitem', { name: 'Remove account', exact: true }).click()
    await button(dialog, choice).click()
    await dialog.waitFor({ state: 'hidden' })
  }
  await original.waitFor({ state: 'detached' })
  await extra.locator('.vk-ms-usage-facts').waitFor()
  await go.locator('.ov-item').first().waitFor()
  assert.equal(await extra.getAttribute('data-account'), id)
  assert.equal(await go.locator('[data-account]').count(), 1)
  await button(extra, 'Account actions').click()
  await extra.getByRole('menuitem', { name: 'Delete credential', exact: true }).click()
  await button(dialog, 'Delete credential').click()
  await library.locator('[data-brand=opencode]').waitFor({ state: 'detached' })
  console.log('Go removal preserved the extra account and left no supplement entry')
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
  assert.equal(await tip.locator('.vk-ms-usage .vk-usage-bucket').count(), 1)
  await button(tip, 'Refresh').waitFor()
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
  await dock.click()
  await button(tip, 'Refresh').click()
  await tip.locator('[data-ov-usage-tip][aria-busy=false]').waitFor()
  assert.equal(reads(), before + 1)
  await button(tip, 'Models').click()
  await tip.waitFor({ state: 'hidden' })
  await page.locator('[data-service=minimax-cn] [data-account=minimax-cn]').waitFor()
  await button(page, 'Back to chat').click()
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
  if (contractsOnly) return checkContracts(version, harness(version).home)
  assert.equal(createHash('sha256').update(readFileSync(archive)).digest('hex'), sha256)
  const { cli, web, home } = harness(version)
  if (packagesOnly) return checkPackages({ cli, web, home, browser, button, modelButton, settings, manifest })
  if (updatesOnly) return checkUpdates({ cli, web, home, browser, button, modelButton, manifest })
  if (!detectionOnly && !lifecycleOnly && !gitOnly && !environmentOnly && !skillsOnly && !iconsOnly && !qwenOnly && !usageOnly && !optimizationOnly && !archiveOnly && !collabOnly && !notificationsOnly && !themeOnly) await dynamic(path.join(base, version), path.join(home, 'test-catalog'), node)
  const config = () => cli('web', '--dump-config')
  assert(!config().includes(runtimeName))
  cli('plugin', '--profile', 'web', 'add', 'file:' + archive.replaceAll('\\', '/'))
  const installed = config()
  assert(installed.includes(runtimeName))
  assert(installed.includes('documentsDirectory:') && installed.includes(path.basename(run)))
  for (const file of ['lib/client.js', 'lib/index.js', 'lib/theme.js', 'lib/models.js', 'lib/detection.js', 'lib/detection-worker.mjs', ...dubiasFiles.map(file => 'lib/' + file), 'lib/environment.js', 'lib/project-groups.js', 'lib/usage.js', 'lib/optimization.js', 'lib/optimization-worker.js', 'lib/git.js', 'lib/archive.js', 'lib/collaboration.js', 'lib/memory.js', 'lib/notifications.js', 'lib/skills.js', 'lib/node-worker.mjs', 'lib/python-worker.py']) {
    assert.deepEqual(readFileSync(path.join(home, 'profiles/web/node_modules', manifest.name, 'node_modules', runtimeName, file)),
      readFileSync(path.join('packages/openvulcan', file)))
  }
  if (lifecycleOnly) return web(browser, async page => {
    await button(page, 'Continue').click({timeout:35000})
    await modelButton(page).waitFor({timeout:35000})
    writeFileSync(path.join(home,'start-probe'), 'ready')
    const result = path.join(home,'probe.json')
    const until = Date.now() + 1200000
    while (!existsSync(result) && Date.now() < until) await page.waitForTimeout(200)
    assert(existsSync(result), 'Timed out during the plugin lifecycle audit')
    const report = JSON.parse(readFileSync(result, 'utf8'))
    assert(!report.error, report.error)
    console.log(version, JSON.stringify(report))
  })
  if (themeOnly) {
    await web(browser, async page => {
      await button(page, 'Continue').click({ timeout: 35000 })
      await modelButton(page).waitFor({ timeout: 35000 })
      await settings(page)
      await checkTheme(page, home, path.join(base, version))
      await closeSettings(page)
      await checkDesktopWorkspace(page, 'darwin')
    })
    return web(browser, async page => {
      await modelButton(page).waitFor({ timeout: 35000 })
      await checkDesktopWorkspace(page, 'win32')
      await settings(page)
      await restoreTheme(page)
    })
  }
  if (gitOnly) return checkGit({home,host:path.join(base,version),browser,web,button,modelButton,settings,closeSettings})
  if (optimizationOnly) return checkOptimization({home,host:path.join(base,version),web,browser,button,settings})
  if (collabOnly) return web(browser, page => checkCollaboration({page, home, button, modelButton, settings, closeSettings}))
  if (archiveOnly) return checkArchive({home,host:path.join(base,version),web,browser,button,modelButton,settings})
  if (detectionOnly) return web(browser, page => checkDetection({page, home, button, modelButton, settings}))
  if (usageOnly) return web(browser, page => checkUsagePage({page, home, button, modelButton, settings}))
  if (notificationsOnly) return web(browser, page => checkNotifications({page, home, button, modelButton, settings, closeSettings}))
  if (qwenOnly) return checkQwen({ browser, home, web, button, modelButton, settings })
  if (iconsOnly) return web(browser, page => checkComponentIcons({ page, home, button, modelButton, closeSettings }))
  if (skillsOnly) return checkSkills({ browser, home, web, button, modelButton, closeSettings, cli })
  if (environmentOnly) {
    await checkEnvironment({ browser, home, web, button, modelButton, settings, closeSettings })
    return
  }
  await checkLocaleUpgrade(path.join(home, 'locale-upgrade'), path.join(home, 'profiles/web/node_modules', manifest.name, 'node_modules', runtimeName), runtimeName)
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
  await web(browser, async page => {
    await modelButton(page).waitFor({ timeout: 35000 })
    await settings(page)
    await checkSettingsPage(page, home)
    await checkTheme(page, home, path.join(base, version))
    await checkProviderOrder(page, false)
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
    await checkDesktopWorkspace(page, 'darwin')
  })
  console.log(version, 'native provider, Codex usage and model visibility passed')
  await web(browser, async page => {
    await button(page, /^Select model, current Native Doc/).waitFor({ timeout: 35000 })
    await settings(page)
    await restoreTheme(page)
    await checkProviderOrder(page, true)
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
    const ring = page.locator('[data-composer-dock] [style*="--dsh-context-"] button')
    await ring.click()
    const presets = page.locator('.ov-quick-nodes')
    await presets.locator('[data-node="200000"]').click()
    await presets.locator('[data-node="200000"][aria-pressed=true]').waitFor()
    await ring.locator('.ov-locked-node').waitFor()
    await page.screenshot({ path: path.join(home, 'threshold-chatgpt.png') })
    await ring.click()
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
    assert.deepEqual(trace.filter(e => e.endpoint === 'inline').map(e => e.threshold), [200000])
    const ring = page.locator('[data-composer-dock] [style*="--dsh-context-"] button')
    await ring.click()
    const presets = page.locator('.ov-quick-nodes')
    await presets.locator('[data-node="200000"][aria-pressed=true]').waitFor()
    await presets.locator('.vk-sum-title button').click()
    await presets.locator('.vk-sum-title button:disabled').waitFor()
    await ring.click()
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
    await gateway.locator('.vk-ms-usage-note').waitFor()
    assert.equal(await gateway.locator('.vk-ms-usage-facts').count(), 0)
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
    // Keep the live catalog online while the separate account lookup fails.
    // 模拟账号目录暂时失败，宿主仍返回自定义供应商和托管账号的模型路由。
    const accountURL = '**/api/openvulcan/accounts'
    await page.route(accountURL, route => route.fulfill({ status: 409, body: '' }))
    await settings(page)
    const reloadAccounts = page.locator('.ov-models [role=alert] button').filter({ hasText: 'Reload' })
    await reloadAccounts.waitFor()
    assert.equal(await page.locator('[data-brand^="ov-account-"], [data-entry^="ov-account-"]').count(), 0)
    await page.locator('[data-brand=ov-fixture]').waitFor()
    await page.unroute(accountURL)
    await reloadAccounts.click()
    await page.locator('[data-brand=open-design]').waitFor()
    await reloadAccounts.waitFor({ state: 'detached' })
    assert.equal(await page.locator('[data-brand^="ov-account-"]').count(), 0)
    console.log('Internal account routes stayed out of the provider list during account service recovery')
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
    await button(page, 'General').click()
    await page.locator('[data-ov-choice=vulcan-light]').click()
    await page.locator('html[data-ov-skin=vulcan-light]').waitFor()
    await closeSettings(page)
    const size = page.viewportSize()
    await page.setViewportSize({ width: 1760, height: 880 })
    const selectedRow = page.locator('[data-slot=sidebar] [role=treeitem][aria-selected=true]').first()
    await selectedRow.waitFor()
    const project = page.locator('[data-ov-project]')
    await project.waitFor()
    const workspace = await project.boundingBox()
    const title = await page.locator('[data-slot="conversation.session.header"] nav').boundingBox()
    const tabs = await page.locator('[data-conversation-tabs]').boundingBox()
    const corner = await page.locator('[data-conversation-header-corner]').boundingBox()
    assert(workspace.x + workspace.width <= title.x && title.y + title.height <= tabs.y)
    assert(tabs.y < corner.y + corner.height && corner.y < tabs.y + tabs.height)
    const footer = page.locator('[data-ov-status]')
    const status = await footer.boundingBox()
    const dock = await page.locator('[data-composer-dock]').boundingBox()
    const repo = await footer.locator('a').boundingBox()
    assert(dock.x >= status.x && dock.x + dock.width <= repo.x)
    assert(dock.y >= status.y && dock.y + dock.height <= status.y + status.height)
    await page.locator('[data-composer-dock] [data-composer-stat] button').first().click({ trial: true })
    assert.equal(await selectedRow.evaluate(el => getComputedStyle(el).backgroundClip), 'padding-box')
    const tick = page.locator('nav[aria-label] button[data-index][aria-label]').first()
    await tick.hover()
    const card = page.locator('nav > [role=tooltip][style*="--turn-preview-center"]')
    await card.waitFor()
    const border = await card.evaluate(el => getComputedStyle(el).borderLeftWidth)
    assert.equal(border, '2px')
    await page.screenshot({ path: path.join(home, 'turn-preview.png'), animations: 'disabled' })
    await page.setViewportSize(size)
    await settings(page)
    await button(page, 'General').click()
    await page.locator('.ov-skin-title button').click()
    await page.locator('html:not([data-ov-skin])').waitFor()
    await button(page, 'Models').click()
    await page.locator('[data-brand=open-design]').click()
    const gateway = page.locator('[data-service=open-design]')
    await gateway.getByText('Design test', { exact: true }).waitFor()
    await gateway.locator('[role=switch][aria-checked=false]').click()
    await gateway.locator('[role=switch][aria-checked=false]').waitFor({ state: 'detached' })
    await checkDesignLogin(page, home)
    await checkTokenRhythm(page, home)
    await closeSettings(page)
    await checkWebProviders(page, home)
  })
  console.log(version, 'account registration, restart, selection and credentials passed')
  cli('plugin', '--profile', 'web', 'remove', manifest.name)
  assert(!config().includes(runtimeName))
  // The profile keeps user overrides for reinstall. Check the active bundles and the native UI.
  // 用户配置留给重装恢复。卸载状态以实际加载的包和原生页面为准。
  const { bundles } = JSON.parse(readFileSync(path.join(home, 'profiles/web/package.json'), 'utf8')).dsh.profile
  assert(!bundles.includes(manifest.name) && !bundles.includes(runtimeName))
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
  cli('plugin', '--profile', 'web', 'add', 'file:' + archive.replaceAll('\\', '/'))
  try {
    await web(browser, async page => {
      await button(page, /^Select model, current Native Doc/).waitFor({ timeout: 35000 })
      await settings(page)
      await button(page, 'Multimodal models').click()
      const media = page.locator('.ov-media')
      await media.locator('[data-media-node=video_gen]').click()
      await media.locator('[data-provider=minimax-cn]').getByRole('checkbox', { checked: true }).waitFor()
      await media.locator('[data-media-node=image_gen]').click()
      await media.locator('[data-provider=openai]').first().waitFor()
      assert.equal(await media.locator('[data-provider=openai]').getByRole('checkbox', { checked: true }).count(), 0)
    })
  } finally {
    cli('plugin', '--profile', 'web', 'remove', manifest.name)
  }
  assert(!config().includes(runtimeName))
  console.log(version, 'reinstall retained the explicit media choices')
}

const browser = contractsOnly ? undefined : await chromium.launch({
  headless: true,
  // Exercise real scrollbar gutters when the conversation and sidebar overflow.
  ...(collabOnly && { ignoreDefaultArgs: ['--hide-scrollbars'] }),
})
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
  await browser?.close()
}
