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

async function returnToModels(page) {
  await button(page, 'Models').click()
  await page.locator('.ov-models [data-brand=openai]').click()
}

export async function checkTheme(page, home, host) {
  await button(page, 'General').click()
  const panel = controls(page)
  await panel.waitFor()
  assert.equal(await page.locator('html:is([data-ov-skin],[data-ov-square])').count(), 0)
  assert.equal(await panel.locator('[data-ov-choice][aria-pressed=true]').count(), 0)
  const choose = async (id, expected = id) => {
    const selector = '[data-ov-choice="vulcan-' + id + '"]'
    await panel.locator(selector).click()
    await panel.locator(selector + '[aria-pressed=true]').waitFor()
    await active(page, expected).waitFor()
    assert.equal(await page.locator('body[data-ds-dark-theme]').count(), Number(expected !== 'light'))
  }
  await page.emulateMedia({ colorScheme: 'light' })
  await choose('auto', 'light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await active(page, 'dark').waitFor()
  await page.emulateMedia({ colorScheme: 'light' })
  await active(page, 'light').waitFor()
  await panel.getByRole('switch').click()
  await page.locator('html[data-ov-square]').waitFor()
  const expected = hostTokens(host)
  const checkTokens = async () => {
    const actual = await page.evaluate(() => [...document.body.style].filter(k => k.startsWith('--dsw-')).sort())
    assert.deepEqual(actual, expected)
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
  await page.locator('html:not([data-ov-skin])[data-ov-square]').waitFor()
  await panel.locator('.ov-skin-title button').waitFor({ state: 'detached' })
  assert.equal(await nativeLight(page).getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('body[data-ds-dark-theme]').count(), 0)
  await choose('command')
  await checkTokens()
  await page.screenshot({ path: path.join(home, 'theme.png') })
  await returnToModels(page)
  console.log('Vulcan themes and', expected.length, 'host tokens passed')
}

const nativeLight = page => page.locator('button[aria-pressed]:not([data-ov-choice])').filter({ hasText: /^Light$/ })

export async function restoreTheme(page) {
  await active(page, 'command').waitFor()
  await button(page, 'General').click()
  const panel = controls(page)
  await panel.locator('[data-ov-choice=vulcan-command][aria-pressed=true]').waitFor()
  await panel.locator('[role=switch][aria-checked=true]').waitFor()
  await panel.locator('.ov-skin-title button').click()
  await page.locator('html:not([data-ov-skin])[data-ov-square]').waitFor()
  assert.equal(await nativeLight(page).getAttribute('aria-pressed'), 'true')
  await panel.getByRole('switch').click()
  await page.locator('html:not([data-ov-square])').waitFor()
  await panel.waitFor()
  assert.deepEqual(await page.evaluate(() => [...document.body.style].filter(k => /^--(?:ov-|dsw-)/.test(k))), [])
  await returnToModels(page)
  console.log('Vulcan theme restart and native restoration passed')
}
