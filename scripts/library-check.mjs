import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { selected } from '../tests/images-upstream.mjs'
import { builtinProviders, getAllBuiltinModels, getBuiltinModels } from '@earendil-works/pi-ai/providers/all'

const library = page => page.locator('.ov-models')
const route = (page, name) => library(page).locator('.ov-route').filter({ hasText: name })
const button = (page, name) => page.getByRole('button', { name, exact: true })

async function selectDefault(page, name, effort) {
  const row = route(page, name)
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click()
  const details = library(page).locator('.ov-details')
  await details.locator('dl').waitFor()
  const reasoning = details.getByRole('combobox', { name: 'Reasoning' })
  if (effort) await reasoning.selectOption(effort)
  const save = button(details, 'Set as default')
  // Reloading a just-saved host preference can collapse the row before the next click.
  // 宿主写配置后可能重挂设置页，仅在点击前重新打开收起的详情。
  const closed = row.and(library(page).locator('[aria-expanded=false]'))
  await save.or(closed).first().waitFor()
  if (await closed.isVisible()) {
    await row.click()
    if (effort) await reasoning.selectOption(effort)
  }
  await save.click()
  await row.locator('.ov-default').waitFor()
  // A remount drops transient saved notices. Check the persisted model and effort,
  // reopening the row without issuing a second settings write.
  // 重挂载会清空临时提示。只展开检查已保存的模型和强度，不重复写入。
  if (await row.getAttribute('aria-expanded') !== 'true') await row.click()
  await details.locator('dl').waitFor()
  if (effort) assert.equal(await reasoning.inputValue(), effort)
}

const windowSize = page => library(page).getByRole('combobox', { name: 'Window size' })
const capacity = page => library(page).locator('.ov-details dl div').filter({ hasText: 'Context window' }).locator('dd')

// Harness may replace the panel after a successful settings mutation. Only reopen the
// read-only view in that case. Never resubmit a write to make an assertion pass.
// 宿主可在写入成功后重新挂载面板。只重新展开查看，绝不重复提交。
async function expectCapacity(page, tokens) {
  const expected = capacity(page).filter({ hasText: tokens.toLocaleString('en-US') })
  const closed = library(page).locator('.ov-route[aria-expanded=false]:enabled').filter({ hasText: 'GPT-6.3 Astra' })
  for (let attempt = 0; attempt < 3; attempt++) {
    await expected.or(closed).first().waitFor()
    if (await expected.isVisible()) return
    if (await closed.isVisible()) await closed.click()
  }
  await expected.waitFor()
}

export async function mediaSelection(page, home, action) {
  await button(library(page), 'Multimodal models').click()
  const media = library(page).locator('.ov-media')
  const provider = media.locator('[data-provider="openai"]')
  await provider.locator('.ov-head').click()
  const toggle = checked => provider.getByRole('switch', { name: selected.name, exact: true, checked })
  const initial = action !== 'enable'
  await toggle(initial).waitFor()
  assert.equal(await media.getByRole('switch', { checked: true }).count(), Number(initial))
  if (action !== 'check') {
    await toggle(initial).click()
    await toggle(!initial).waitFor()
    assert.equal(await media.getByRole('switch', { checked: true }).count(), Number(!initial))
  }
  if (action === 'enable') await page.screenshot({ path: join(home, 'media.png') })
  await button(library(page), 'Model library').click()
}

export async function checkRestoredWindow(page) {
  await route(page, 'GPT-6.3 Astra').click()
  await expectCapacity(page, 500000)
  assert.equal(await windowSize(page).inputValue(), '500000')
  await windowSize(page).selectOption('0')
  await expectCapacity(page, 272000)
  assert.equal(await windowSize(page).inputValue(), '0')
}

export async function checkLibrary(page, home) {
  assert.equal(await library(page).count(), 1)
  await button(library(page), 'Model catalog').click()
  const directory = library(page).locator('.ov-directory')
  const { index, documents: { openai: document } } = JSON.parse(readFileSync(new URL('../packages/model-catalog/builtin.json', import.meta.url)))
  const provider = directory.locator('[data-provider="openai"]')
  await provider.getByText('GPT-6.3 Astra', { exact: true }).waitFor()
  await directory.getByRole('status').filter({ hasText: '404' }).waitFor()
  assert.equal(await directory.getByRole('alert').count(), 0)
  await page.screenshot({ path: join(home, 'catalog-missing.png') })
  await button(directory, 'Download updates').click()
  await directory.getByRole('status').filter({ hasNotText: '404' }).waitFor()
  const upload = doc => directory.locator('input[type=file]').setInputFiles({
    name: 'openai.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ index, document: doc })),
  })
  await upload(document + ' ')
  await directory.getByRole('alert').waitFor()
  await upload(document)
  await directory.getByRole('status').waitFor()
  assert.equal(await directory.getByRole('alert').count(), 0)
  assert.equal(await provider.locator('.ov-row').count(), JSON.parse(document).entries.flatMap(e => e.models).length)
  await page.screenshot({ path: join(home, 'catalog.png') })
  await button(library(page), 'Model library').click()
  const search = library(page).getByRole('searchbox')
  await search.fill('definitely-not-a-matching-model')
  assert.equal(await library(page).locator('.ov-route').count(), 0)
  await button(page, 'Clear filters').click()
  await search.fill('GPT-6.3-ASTRA')
  assert.equal(await library(page).locator('.ov-route').count(), 1)
  await selectDefault(page, 'GPT-6.3 Astra', 'high')
  const details = library(page).locator('.ov-details')
  await expectCapacity(page, 272000)
  assert.match(await details.innerText(), /image/)
  const windows = windowSize(page)
  assert.equal(await windows.inputValue(), '0')
  assert.equal(await windows.locator('option[value="1000000"]').evaluate(option => option.disabled), true)
  for (const tokens of [375000, 872000, 500000]) {
    await windows.selectOption(String(tokens))
    await expectCapacity(page, tokens)
  }
  await page.screenshot({ path: join(home, 'default.png') })
  await search.fill('')
  await library(page).locator('[data-brand=ov-fixture]').click()
  await selectDefault(page, 'Native Doc')
  assert.equal(await details.getByRole('combobox').count(), 0)
  await library(page).locator('[data-brand=openai]').click()
}

export async function createNativeProvider(page) {
  await button(page, 'Add provider').click()
  const dialog = page.locator('dialog.ov-modal')
  await dialog.locator('[data-add=custom]').click()
  await button(page, 'Add model').click()
  for (const [label, value] of [
    ['Provider ID', 'ov-fixture'], ['Display name', 'Native Fixture'],
    ['Base URL', 'https://native-fixture.invalid/v1'], ['API key', 'local-test-only'],
    ['Model ID 1', 'fixture/doc'], ['Display name 1', 'Native Doc'],
    // Earlier hosts reserve 65,536 headroom tokens in addition to output when switching routes.
    // 旧宿主跨路由时除输出外另留 65,536，测试模型须有正的上下文预算。
    ['Context window 1', '131072'], ['Max output tokens 1', '8192'],
  ]) {
    await page.getByLabel(label, { exact: true }).filter({ visible: true }).fill(value)
  }
  await button(dialog, 'Add provider').click()
  await page.locator('[data-brand=ov-fixture]').click()
  await button(page, 'Provider settings').click()
  assert.equal(await dialog.getByLabel('API key', { exact: true }).inputValue(), '')
  assert.equal(await dialog.getByLabel('Model ID 1').inputValue(), 'fixture/doc')
  await dialog.getByLabel('Display name', { exact: true }).fill('Native Fixture Updated')
  await button(dialog, 'Save').click()
  await page.locator('[data-brand=ov-fixture]').filter({ hasText: 'Updated' }).waitFor()
  const aux = button(page, 'Auxiliary model')
  if (await aux.count()) {
    await aux.click()
    const select = page.getByRole('combobox', { name: 'Auxiliary model' })
    const value = JSON.stringify(['ov-fixture', 'fixture/doc'])
    await select.selectOption(value)
    await page.waitForFunction(key => document.querySelector('.ov-aux select')?.value === key, value)
    await select.selectOption('')
    await page.waitForFunction(() => document.querySelector('.ov-aux select')?.value === '')
    await button(page, 'Model library').click()
  }
}

export async function checkNativeProvider(page, home) {
  const provider = library(page).locator('article[data-service="ov-fixture"]')
  await library(page).locator('[data-brand=ov-fixture]').click()
  await route(page, 'Native Doc').click()
  await provider.locator('.ov-details dl').waitFor()
  const text = await library(page).innerText()
  assert.match(text, /131,072/)
  assert.match(text, /8,192/)
  assert(!text.includes('local-test-only'))
  assert.equal(await library(page).getByRole('switch').count(), 0)
  await page.screenshot({ path: join(home, 'native.png') })
  await route(page, 'Native Doc').locator('.ov-default').waitFor()
  const owner = provider.locator('.ov-owner')
  await button(owner, 'Name account').click()
  await owner.getByLabel('Account name').fill('Primary')
  await button(owner, 'Save').click()
  await owner.getByText('Primary', { exact: true }).waitFor()
  await page.locator('[data-ov-route=ov-fixture] .ov-dock-label').filter({ hasText: 'Primary' }).first().waitFor({ state: 'attached' })
  await button(library(page), 'Accounts').click()
  const panel = page.locator('.ov-accounts')
  const source = panel.getByLabel('Account provider')
  await source.waitFor()
  const original = panel.locator('[data-original][data-account=ov-fixture]')
  await original.getByText('Primary', { exact: true }).waitFor()
  await button(original, 'Rename').click()
  await button(original, 'Reset name').click()
  await button(original, 'Name account').click()
  await original.getByLabel('Account name').fill('Personal')
  await button(original, 'Save').click()
  await original.getByText('Personal', { exact: true }).waitFor()
  const options = await source.locator('option').evaluateAll(items => items.map(item => item.value))
  const builtin = builtinProviders().map(p => p.id).filter(id => getBuiltinModels(id).length || !getAllBuiltinModels(id).length)
  for (const id of [...builtin, 'deepseek-official', 'deepseek-account', 'ov-fixture', 'openvulcan-chatgpt']) {
    assert(options.includes(id), 'Missing account provider: ' + id + ' from ' + options.join(' '))
  }
  const add = async (id, label, key) => {
    await source.selectOption(id)
    await panel.getByLabel('Account name').fill(label)
    if (key) await panel.getByLabel('API key').fill(key)
    const [result] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/openvulcan/accounts') &&
        response.request().postDataJSON()?.action === 'add'),
      button(panel, 'Add account').click(),
    ])
    assert(result.ok(), 'Failed to register ' + id)
    assert(!key || !(await result.text()).includes(key))
    const entry = panel.locator('[data-account]').filter({ hasText: label })
    await entry.waitFor()
    return entry
  }
  const spare = await add('openai', 'Secondary API', 'fixture-spare')
  await button(spare, 'Remove account').click()
  await button(spare, 'Remove account').click()
  await spare.waitFor({ state: 'detached' })
  await add('deepseek-official', 'API 2', 'test-api-only')
  const platform = await add('deepseek-account', 'DeepSeek 2')
  await button(platform, 'Provider sign-in').click()
  await platform.getByRole('link', { name: 'Open sign-in page' }).waitFor()
  const events = () => readFileSync(join(home, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s))
  const { callback } = events().find(e => e.endpoint === 'platform-login')
  assert.equal((await fetch(callback, { redirect: 'manual' })).status, 302)
  await platform.getByText(/Connected/).waitFor()
  const extra = await add('ov-fixture', 'Second key', 'fixture-second')
  await button(extra, 'Rename').click()
  await extra.getByLabel('Account name').fill('Work')
  await button(extra, 'Save').click()
  await panel.getByText('Work', { exact: true }).waitFor()
  await button(original, 'Rename').click()
  await original.getByLabel('Account name').fill(' work ')
  await button(original, 'Save').click()
  await original.getByRole('alert').waitFor()
  await button(original, 'Cancel').click()
  await original.getByText('Personal', { exact: true }).waitFor()
  assert.equal(await panel.locator('[data-account=ov-fixture]').count(), 1)
  await page.screenshot({ path: join(home, 'accounts.png') })
}

export async function accountSwitch(page, home, secondary) {
  const trigger = page.getByRole('button', { name: /^Select model, current Native Doc/ })
  await trigger.waitFor({ timeout: 35000 })
  await trigger.click()
  await page.getByRole('menuitem', { name: secondary ? /Account.*Personal/ : /Account.*Work/ }).click()
  const target = page.getByRole('menuitemradio', { name: secondary ? 'Work' : 'Personal', exact: true })
  await target.waitFor()
  await page.screenshot({ path: join(home, 'switch-' + secondary + '.png') })
  await target.click()
  await target.waitFor({ state: 'hidden' })
  await page.locator('.ov-dock-label').filter({ hasText: secondary ? 'Work' : 'Personal' }).first().waitFor({ state: 'attached' })
  await page.locator('[contenteditable=true]').first().fill('Check account ' + secondary)
  await button(page, 'Send message').click()
  const who = secondary ? 'secondary' : 'original'
  await page.getByText('Reply via ' + who, { exact: true }).first().waitFor()
  const trace = readFileSync(join(home, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s))
  assert(trace.some(e => e.endpoint === 'native' && e.who === who))
  for (const endpoint of ['api-models', 'platform-models']) assert(trace.some(e => e.endpoint === endpoint), endpoint)
}
