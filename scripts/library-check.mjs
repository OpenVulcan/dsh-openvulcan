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
  const open = async id => {
    await media.locator('[data-media-node="' + id + '"]').click()
    await media.locator('[data-media-view="' + id + '"]').waitFor()
  }
  await open('image_gen')
  const filter = media.getByRole('searchbox')
  await filter.fill('no-such-provider-or-model')
  assert.equal(await media.getByRole('switch').count(), 0)
  await filter.fill('openai')
  await open('transcribe')
  assert.equal(await filter.inputValue(), '')
  assert(await provider.getByRole('switch').count() > 0)
  assert.equal(await provider.getByRole('switch', { name: selected.name, exact: true }).count(), 0)
  assert.equal(await provider.getByRole('switch', { checked: true }).count(), 0)
  for (const id of ['fetch', 'video_read', 'audio_read']) {
    await open(id)
    await media.getByRole('status').waitFor()
    assert.equal(await media.getByRole('switch').count(), 0)
  }
  await open('image_gen')
  if (action === 'enable') {
    const all = media.locator('.ov-media-select input')
    const toolbar = media.getByRole('toolbar')
    const checked = media.locator('.ov-row input:checked')
    const brands = media.getByRole('combobox', { name: 'Choose a provider' })
    const row = provider.first()
    await row.locator('.ov-media-brand').waitFor()
    await row.locator('img').waitFor()
    for (const label of ['Generate', 'Edit', 'Text input', 'Image input', 'Image output']) {
      await row.getByRole('img', { name: label, exact: true }).waitFor()
    }
    await row.locator('input').check()
    assert(await all.evaluate(box => box.indeterminate))
    await filter.fill('openai')
    assert.equal(await checked.count(), 0)
    await all.check()
    const total = await provider.getByRole('switch').count()
    assert(total > 1)
    assert.equal(await checked.count(), total)
    await page.screenshot({ path: join(home, 'media-batch.png') })
    await button(toolbar, 'Enable').click()
    await toolbar.waitFor({ state: 'hidden' })
    await provider.getByRole('switch', { checked: false }).first().waitFor({ state: 'hidden' })
    await filter.fill('')
    assert.equal(await media.getByRole('switch', { checked: true }).count(), total)
    await all.check()
    assert(await checked.count() > total)
    await brands.selectOption('openai')
    assert.equal(await checked.count(), 0)
    assert.equal(await media.getByRole('switch').count(), total)
    await all.check()
    assert.equal(await checked.count(), total)
    await button(toolbar, 'Disable').click()
    await toolbar.waitFor({ state: 'hidden' })
    await media.getByRole('switch', { checked: true }).first().waitFor({ state: 'hidden' })
    await brands.selectOption('')
    await all.check()
    await open('transcribe')
    assert.equal(await checked.count(), 0)
    await open('image_gen')
    assert.equal(await checked.count(), 0)
  }
  const toggle = checked => provider.getByRole('switch', { name: selected.name, exact: true, checked })
  const initial = action !== 'enable'
  await toggle(initial).waitFor()
  assert.equal(await media.getByRole('switch', { checked: true }).count(), Number(initial))
  if (action !== 'check') {
    await toggle(initial).click()
    await toggle(!initial).waitFor()
    assert.equal(await media.getByRole('switch', { checked: true }).count(), Number(!initial))
  }
  if (action === 'enable') {
    await page.screenshot({ path: join(home, 'media.png') })
    const viewport = page.viewportSize()
    await page.setViewportSize({ width: 800, height: 700 })
    const compact = media.locator('aside select')
    await compact.selectOption('transcribe')
    await media.locator('[data-media-view=transcribe]').waitFor()
    await compact.selectOption('image_gen')
    await toggle(true).waitFor()
    await page.setViewportSize(viewport)
    await media.locator('[data-media-node=image_gen][aria-pressed=true]').waitFor()
  }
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
  const disclosure = provider.locator('.ov-directory-toggle')
  await disclosure.waitFor()
  assert.equal(await directory.locator('.ov-row').count(), 0)
  assert.equal(await directory.locator('[data-provider="nodeai"]').count(), 0)
  await page.screenshot({ path: join(home, 'catalog-closed.png') })
  await disclosure.click()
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
  await disclosure.click()
  assert.equal(await directory.locator('.ov-row').count(), 0)
  await button(library(page), 'Model library').click()
  const search = library(page).locator('.vk-ms-rail').getByRole('searchbox')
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

export async function createNativeProvider(page, home) {
  await button(page, 'Add provider').click()
  const dialog = page.locator('dialog.ov-modal')
  await dialog.locator('[data-add=custom]').click()
  await button(page, 'Add model').click()
  for (const [label, value] of [
    ['Provider ID', 'ov-fixture'], ['Display name', 'Native Fixture'],
    ['Base URL', 'https://native-fixture.invalid/v1'], ['API key', 'local-test-only'],
    ['Model ID 1', 'fixture/doc'], ['Display name 1', 'Native Doc'],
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
  const aux = library(page).locator('.ov-toolbar').getByRole('button', { name: 'Auxiliary model' })
  const control = library(page).locator('.ov-aux')
  const trigger = control.locator('.ov-aux-trigger')
  const search = control.getByRole('searchbox')
  const doc = control.getByRole('menuitemradio').filter({ hasText: 'fixture/doc' })
  const visibility = checked => library(page).getByRole('switch', { name: 'Native Doc', checked })
  await aux.click()
  await trigger.click()
  await doc.waitFor()
  await page.screenshot({ path: join(home, 'auxiliary-picker.png') })
  await search.fill('fixture/doc')
  assert.equal(await control.getByRole('menuitemradio').count(), 1)
  await search.press('Enter')
  await trigger.filter({ hasText: 'Native Doc' }).waitFor()
  await button(page, 'Model library').click()
  await visibility(true).click()
  await visibility(false).waitFor()
  await aux.click()
  await trigger.filter({ hasText: 'Unavailable' }).click()
  await search.fill('fixture/doc')
  await control.getByRole('status').waitFor()
  assert.equal(await doc.count(), 0)
  await search.press('Escape')
  await trigger.filter({ hasText: 'Unavailable' }).waitFor()
  await button(page, 'Model library').click()
  await visibility(false).click()
  await visibility(true).waitFor()
  await aux.click()
  await trigger.filter({ hasText: 'Native Doc' }).click()
  await control.getByRole('menuitemradio', { name: 'Automatic' }).click()
  await trigger.filter({ hasText: 'Automatic' }).waitFor()
  await button(page, 'Model library').click()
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
  await provider.getByRole('switch', { name: 'Native Doc', checked: true }).waitFor()
  await page.screenshot({ path: join(home, 'native.png') })
  await route(page, 'Native Doc').locator('.ov-default').waitFor()
  const owner = provider.locator('[data-original]')
  await button(owner, 'Name account').click()
  const rename = owner.getByRole('dialog')
  await rename.getByLabel('Account name').fill('Cancelled')
  await page.keyboard.press('Escape')
  await rename.waitFor({ state: 'detached' })
  await button(owner, 'Name account').click()
  await owner.getByLabel('Account name').fill('Primary')
  await button(owner, 'Save').click()
  await owner.getByText('Primary', { exact: true }).waitFor()
  await button(page, 'Back to chat').click()
  const dock = page.locator('[data-ov-route=ov-fixture]').filter({ hasText: 'Primary' }).first()
  await dock.waitFor()
  await dock.click()
  const tip = page.locator('body > [role=dialog]:has([data-ov-usage-tip])')
  await tip.getByText(/Primary/).first().waitFor()
  assert.equal(await tip.getByRole('progressbar').count(), 0)
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: /^Select model/ }).click()
  await page.getByRole('menuitem', { name: 'Manage models', exact: true }).click()
  await owner.getByText('Primary', { exact: true }).waitFor()
  const panel = library(page)
  const options = await page.evaluate(async () => {
    const response = await fetch('/api/openvulcan/accounts', {
      method: 'POST', headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'status' }),
    })
    return (await response.json()).sources.map(s => s.id)
  })
  const original = panel.locator('[data-original][data-account=ov-fixture]')
  await original.getByText('Primary', { exact: true }).waitFor()
  await button(original, 'Rename').click()
  await button(original, 'Reset name').click()
  await button(original, 'Name account').click()
  await original.getByLabel('Account name').fill('Personal')
  await button(original, 'Save').click()
  await original.getByText('Personal', { exact: true }).waitFor()
  const builtin = builtinProviders().map(p => p.id).filter(id => getBuiltinModels(id).length || !getAllBuiltinModels(id).length)
  for (const id of [...builtin, 'deepseek-official', 'deepseek-account', 'ov-fixture', 'openvulcan-chatgpt']) {
    assert(options.includes(id), 'Missing account provider: ' + id + ' from ' + options.join(' '))
  }
  const add = async (id, label, key) => {
    const dialog = panel.locator('dialog.ov-modal')
    const family = id.startsWith('deepseek-') ? 'deepseek' : id
    const brand = panel.locator('[data-brand="' + family + '"]')
    if (await brand.count()) await brand.click()
    const service = panel.locator('[data-entry="' + id + '"]')
    if (await service.count()) {
      await service.click()
      await button(panel, 'Add account').click()
    } else {
      if (await brand.count()) await button(panel, 'Add entry').click()
      else {
        await button(panel, 'Add provider').click()
        await dialog.locator('[data-family="' + family + '"]').click()
      }
      await dialog.locator('[data-add="' + id + '"]').click()
      if (id !== 'deepseek-account') await button(dialog, 'Add account').click()
    }
    await dialog.getByLabel('Account name').fill(label)
    if (key) await dialog.getByLabel('API key').fill(key)
    const [result] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/openvulcan/accounts') &&
        response.request().postDataJSON()?.action === 'add'),
      button(dialog, 'Add account').click(),
    ])
    assert(result.ok(), 'Failed to register ' + id)
    assert(!key || !(await result.text()).includes(key))
    await dialog.waitFor({ state: 'detached' })
    const row = (await result.json()).accounts.find(a => a.label === label)
    const entry = panel.locator('.vk-ms-account[data-account="' + row.id + '"]')
    await entry.waitFor()
    return entry
  }
  const spare = await add('openai', 'Secondary API', 'fixture-spare')
  await button(spare, 'Edit credential').click()
  await spare.getByRole('dialog').locator('input[type=password]').fill('fixture-replacement')
  await button(spare, 'Save').click()
  await spare.getByRole('dialog').waitFor({ state: 'detached' })
  await button(spare, 'Account actions').click()
  await spare.getByRole('menuitem').click()
  await button(spare.getByRole('dialog'), 'Delete credential').click()
  await spare.waitFor({ state: 'detached' })
  await add('deepseek-official', 'API 2', 'test-api-only')
  const platform = await add('deepseek-account', 'DeepSeek 2')
  await button(platform, 'Edit credential').click()
  await button(platform, 'Provider sign-in').click()
  await platform.getByRole('link', { name: 'Open sign-in page' }).waitFor()
  const events = () => readFileSync(join(home, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s))
  const { callback } = events().find(e => e.endpoint === 'platform-login')
  assert.equal((await fetch(callback, { redirect: 'manual' })).status, 302)
  await platform.locator('.vk-ms-status').filter({ hasText: 'Connected' }).waitFor()
  if (await platform.getByRole('dialog').isVisible()) await button(platform, 'Close').click()
  const extra = await add('ov-fixture', 'Second key', 'fixture-second')
  await button(extra, 'Rename').click()
  await extra.getByLabel('Account name').fill('Work')
  await button(extra, 'Save').click()
  await extra.getByText('Work', { exact: true }).waitFor()
  await button(original, 'Rename').click()
  await original.getByLabel('Account name').fill(' work ')
  await button(original, 'Save').click()
  await original.getByRole('alert').waitFor()
  await button(original, 'Cancel').click()
  await original.getByText('Personal', { exact: true }).waitFor()
  assert.equal(await panel.locator('[data-account=ov-fixture]').count(), 1)
  await page.screenshot({ path: join(home, 'accounts.png') })
  const table = panel.locator('.vk-ms-models')
  await original.locator('.vk-ms-scope-button').click()
  await table.locator('.ov-catalog-labels input').check()
  await table.getByRole('toolbar').waitFor()
  const top = await extra.evaluate(el => el.getBoundingClientRect().top)
  await extra.locator('.vk-ms-scope-button').click()
  assert.equal(await table.getByRole('toolbar').count(), 0)
  assert(Math.abs(await extra.evaluate(el => el.getBoundingClientRect().top) - top) < 2)
  await extra.getByRole('switch', { checked: true }).click()
  await extra.getByRole('switch', { checked: false }).waitFor()
  await panel.getByRole('switch', { name: 'Native Doc', disabled: true }).waitFor()
  await panel.locator('[data-scope=ov-fixture]').click()
  await panel.getByRole('switch', { name: 'Native Doc', disabled: false }).waitFor()
  await extra.getByRole('switch', { checked: false }).click()
  await extra.getByRole('switch', { checked: true }).waitFor()
  await panel.locator('[data-scope]').filter({ hasText: 'Work' }).click()
  await table.locator('.ov-item').filter({ hasText: 'Native Doc' }).getByRole('checkbox').check()
  await button(table.getByRole('toolbar'), 'Disable').click()
  await panel.getByRole('switch', { name: 'Native Doc', checked: false }).waitFor()
  await button(panel, 'Model picker').click()
  await panel.getByRole('searchbox').fill('Native Doc')
  assert.equal(await panel.getByRole('switch', { name: 'Native Doc' }).count(), 1)
  await panel.locator('.ov-item').filter({ hasText: 'Personal' }).waitFor()
  await panel.getByRole('combobox', { name: 'Services' }).selectOption('ov-fixture')
  const scope = panel.getByRole('combobox', { name: 'Account scope' })
  await scope.selectOption({ label: 'Work' })
  assert.equal(await panel.getByRole('switch', { name: 'Native Doc' }).count(), 0)
  await panel.getByRole('combobox', { name: 'Filter models' }).selectOption('other')
  await panel.locator('.ov-item').filter({ hasText: 'Work' }).waitFor()
  await button(panel, 'Model library').click()
}

// Use the running Harness as the reference in both rounded and square themes.
// 以当前宿主的菜单为参照，原生圆角和 Vulcan 直角主题都适用。
async function checkPickerRows(page, account) {
  const menu = page.getByRole('menu').filter({ has: account })
  const native = menu.getByRole('menuitem').filter({ hasText: 'Native Doc' })
  const manage = menu.getByRole('menuitem', { name: 'Manage models', exact: true })
  const metrics = row => row.evaluate(node => {
    const css = getComputedStyle(node)
    return [css.paddingInlineStart, css.fontSize, css.color, css.borderWidth, css.borderRadius, css.backgroundColor]
  })
  await page.mouse.move(0, 0)
  const idle = await metrics(native)
  for (const item of [account, manage]) assert.deepEqual(await metrics(item), idle)
  await native.hover()
  const hover = await metrics(native)
  assert.notDeepEqual(hover, idle)
  for (const item of [manage, account]) {
    await item.hover()
    assert.deepEqual(await metrics(item), hover)
  }
}

export async function accountSwitch(page, home, secondary) {
  const trigger = page.getByRole('button', { name: /^Select model, current Native Doc/ })
  await trigger.waitFor({ timeout: 35000 })
  await trigger.click()
  const account = page.getByRole('menuitem', { name: secondary ? /Account.*Personal/ : /Account.*Work/ })
  await account.waitFor()
  await checkPickerRows(page, account)
  await account.click()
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
