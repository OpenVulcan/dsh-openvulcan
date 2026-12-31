import assert from 'node:assert/strict'
import { writeFileSync, readFileSync } from 'node:fs'
import { checkLibrary } from './library-check.mjs'
import { join } from 'node:path'

const name = 'GPT-6.3 Astra'
const toggle = page => page.getByRole('switch', { name })
const row = page => page.getByRole('group', { name: 'ChatGPT', exact: true }).getByRole('menuitemradio', { name: /GPT-6\.3 Astra/ })
const click = (page, label) => page.getByRole('button', { name: label, exact: true }).click()
const events = home => readFileSync(join(home, 'events.jsonl'), 'utf8').trim().split('\n').map(s => JSON.parse(s))

export async function login(page, home, { onlyLogin = false } = {}) {
  let authorization
  await page.context().route('https://auth.openai.com/**', async route => {
    authorization = new URL(route.request().url())
    await route.fulfill({ status: 200, body: 'Fixture approval' })
  })
  await page.locator('[data-brand=openai]').click()
  await click(page, 'Add entry')
  await page.locator('[data-add=openvulcan-chatgpt]').click()
  await click(page, 'Continue with ChatGPT')
  const link = page.getByRole('link', { name: 'Open sign-in page' })
  await link.waitFor()
  const url = new URL(await link.getAttribute('href'))
  assert.equal(url.origin + url.pathname, 'https://auth.openai.com/api/accounts/authorize')
  if (authorization) assert.equal(url.href, authorization.href)
  const q = url.searchParams
  assert.equal(q.get('resource'), 'https://api.openai.com/v1')
  assert.equal(q.get('client_id'), 'dynamic_agent_client')
  assert.equal(q.get('code_challenge_method'), 'S256')
  assert(q.get('scope').split(' ').includes('chatgpt.tokens.use.direct'))
  const host = q.get('ext_agent_host_id')
  assert.match(host, /^urn:uuid:[\da-f-]{36}$/)
  const callback = q.get('redirect_uri')
  assert.match(callback, /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/)
  writeFileSync(join(home, 'auth.json'), JSON.stringify({
    host, callback, challenge: q.get('code_challenge'), nonce: q.get('nonce'),
  }))
  assert.equal((await fetch(callback + '?state=wrong')).status, 400)
  const params = new URLSearchParams({ code: 'fixture-code', client_id: 'fixture-app', state: q.get('state') })
  const success = await page.context().newPage()
  const response = await success.goto(callback + '?' + params)
  assert.equal(response.status(), 200)
  assert.equal(success.url(), callback)
  assert.equal(await success.locator('html').getAttribute('lang'), 'en')
  assert(!(await success.content()).includes('fixture-code'))
  await success.screenshot({ path: join(home, 'callback.png') })
  await success.close()
  await toggle(page).waitFor()
  // The account card and the closing approval dialog briefly show the same identity.
  // 授权弹窗关闭前与账号卡片短暂显示同一邮箱，只检查最终的卡片。
  await page.locator('dialog.ov-modal[open]').waitFor({ state: 'hidden' })
  await page.locator('.ov-account-identity').filter({ hasText: 'tester@example.invalid' }).waitFor()
  assert.equal(await page.getByText('Hidden model').count(), 0)
  assert.equal(await page.getByText('Unknown route').count(), 0)
  const card = page.locator('[data-account=openvulcan-chatgpt]')
  await card.locator('.vk-ms-usage-note').waitFor()
  assert.equal(await card.locator('.vk-ms-usage-facts').count(), 0)
  await page.screenshot({ path: join(home, 'plan.png') })
  const model = page.locator('[data-service=openvulcan-chatgpt] button.ov-route').filter({ hasText: name })
  await model.click()
  const speed = page.getByLabel('Response speed', { exact: true })
  await speed.waitFor()
  assert.deepEqual(await speed.locator('option').allTextContents(), ['Standard', 'Fast', 'Ultrafast'])
  await speed.selectOption('ultrafast')
  await speed.locator('option:checked').filter({ hasText: 'Ultrafast' }).waitFor({ state: 'attached' })
  await page.locator('.ov-details').screenshot({ path: join(home, 'chatgpt-speed.png') })
  await speed.selectOption('')
  await speed.locator('option:checked').filter({ hasText: 'Standard' }).waitFor({ state: 'attached' })
  await model.click()
  console.log('ChatGPT model speed choices and reset verified')
  if (onlyLogin) return
  const label = 'Pending ChatGPT account'
  await click(page.locator('[data-service=openvulcan-chatgpt]'), 'Add account')
  const dialog = page.locator('dialog.ov-modal[open]')
  for (let attempt = 0; attempt < 2; attempt++) {
    await dialog.getByLabel('Account name').fill(label)
    await dialog.locator('button[type=submit]').click()
    await link.waitFor()
    assert(!readFileSync(join(home, '.credentials.yaml'), 'utf8').includes(label))
    await click(dialog, 'Cancel')
    await link.waitFor({ state: 'hidden' })
  }
  await click(dialog, 'Close')
  assert(!readFileSync(join(home, '.credentials.yaml'), 'utf8').includes(label))
  await checkLibrary(page, home)
  await toggle(page).click()
  await page.getByRole('switch', { name, checked: false }).waitFor()
}

export async function enable(page, home) {
  await page.getByRole('switch', { name, checked: false }).waitFor()
  const card = page.locator('[data-account=openvulcan-chatgpt]')
  await click(card, 'Edit credential')
  await click(card.getByRole('dialog'), 'Reconnect')
  const link = page.getByRole('link', { name: 'Open sign-in page' })
  await link.waitFor()
  const query = new URL(await link.getAttribute('href')).searchParams
  assert.equal(query.get('client_id'), 'fixture-app')
  assert.equal(query.get('ext_agent_host_id'), JSON.parse(readFileSync(join(home, 'auth.json'))).host)
  await click(page, 'Cancel')
  await link.waitFor({ state: 'hidden' })
  await click(card.getByRole('dialog'), 'Close')
  await toggle(page).click()
  await page.getByRole('switch', { name, checked: true }).waitFor()
}

export async function chat(page, home) {
  await row(page).click()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Select model, current GPT-6\.3 Astra/ }).waitFor()
  await page.locator('[contenteditable=true]').first().fill('OpenVulcan integration')
  await click(page, 'Send message')
  for (const action of ['generate', 'edit']) {
    const allow = page.getByRole('button', { name: 'Allow once', exact: true })
    await allow.waitFor()
    await page.screenshot({ path: join(home, action + '.png') })
    await allow.click()
    await allow.waitFor({ state: 'hidden' })
  }
  await page.getByText('Plan stream accepted', { exact: true }).first().waitFor()
  const media = events(home)
  assert.deepEqual(media.filter(e => ['generate', 'edit'].includes(e.endpoint)).map(e => e.endpoint), ['generate', 'edit'])
  assert.deepEqual(media.filter(e => e.endpoint === 'image-step').map(e => e.step), [0, 1, 2, 3, 4])
  const workspace = join(home, 'deepseek-harness', 'default-workspace')
  assert.deepEqual(readFileSync(join(workspace, 'ov-generated.png')), readFileSync(join(workspace, 'ov-edited.png')))
  assert(events(home).some(e => e.endpoint === 'responses' && e.main))
  await page.screenshot({ path: join(home, 'chatgpt.png') })

  // Switch the same test session to Full access. The second pair must finish without clicking any approval.
  // 在同一隔离测试会话中切到完全权限，第二组生成和编辑必须在无人确认时完成。
  await enableFixtureAccess(page)
  await page.locator('[contenteditable=true]').first().fill('OpenVulcan integration full')
  await click(page, 'Send message')
  const complete = page.getByText('Full access completed', { exact: true }).first()
  const prompt = page.getByRole('button', { name: 'Allow once', exact: true })
  await complete.or(prompt).first().waitFor({ timeout: 30000 })
  assert.equal(await prompt.count(), 0)
  await complete.waitFor()
  const all = events(home)
  assert.deepEqual(all.filter(e => e.endpoint.startsWith('local-')).map(e => e.endpoint), ['local-lookup', 'local-skill-complete'])
  assert.deepEqual(all.filter(e => e.endpoint === 'image-step' && e.full).map(e => e.step), [0, 1, 2, 3, 4])
  assert.deepEqual(all.filter(e => ['generate', 'edit'].includes(e.endpoint)).map(e => e.endpoint),
    ['generate', 'edit', 'generate', 'edit'])
  assert.deepEqual(readFileSync(join(workspace, 'full-ov-generated.png')), readFileSync(join(workspace, 'full-ov-edited.png')))
  await page.screenshot({ path: join(home, 'full-access.png') })
}

export async function checkDisabled(page, home) {
  await page.locator('[contenteditable=true]').first().fill('OpenVulcan integration disabled')
  await click(page, 'Send message')
  await page.getByText('Disabled model checked', { exact: true }).first().waitFor()
  const trace = events(home)
  const compact = trace.filter(e => e.endpoint === 'compact')
  assert.equal(compact.length, 1)
  const restored = trace.filter(e => e.endpoint === 'restored-window')
  assert.deepEqual(restored.map(e => e.turn), [null, 'fixture-state', 'fixture-state'])
  assert(restored.every(e => e.session === compact[0].session))
  assert.deepEqual(trace.filter(e => e.endpoint === 'disabled-result').map(e => e.step), [1, 2])
  assert.equal(trace.filter(e => e.endpoint === 'generate' || e.endpoint === 'edit').length, 4)
  await page.locator('[contenteditable=true]').first().fill('OpenVulcan overflow')
  await click(page, 'Send message')
  await page.getByText('Overflow recovery completed', { exact: true }).first().waitFor()
  const final = events(home)
  assert.deepEqual(final.filter(e => e.endpoint === 'compact').map(e => e.n), [1, 2])
  assert.equal(final.filter(e => e.endpoint === 'overflow').length, 1)
  assert.equal(final.filter(e => e.endpoint === 'overflow-recovered').length, 1)
  assert.equal(final.filter(e => e.endpoint === 'generate' || e.endpoint === 'edit').length, 4)
}

export async function disconnect(page, home) {
  const card = page.locator('[data-account=openvulcan-chatgpt]')
  assert.equal(await card.getByRole('button', { name: 'Reconnect' }).count(), 0)
  await click(card, 'Edit credential')
  const editor = card.getByRole('dialog')
  await click(editor, 'Disconnect')
  await click(editor, 'Disconnect')
  await page.getByRole('combobox', { name: 'ChatGPT account' }).waitFor()
  await click(page, 'Continue with ChatGPT')
  const link = page.getByRole('link', { name: 'Open sign-in page' })
  await link.waitFor()
  const query = new URL(await link.getAttribute('href')).searchParams
  assert.equal(query.get('client_id'), 'fixture-app')
  assert.equal(query.has('agent_name_hint'), false)
  assert.equal(query.get('ext_agent_host_id'), JSON.parse(readFileSync(join(home, 'auth.json'))).host)
  await click(editor, 'Close')
  await click(page, 'General')
  await link.waitFor({ state: 'hidden' })
  await click(page, 'Models')
  await click(card, 'Edit credential')
  await link.waitFor()
  assert.equal(new URL(await link.getAttribute('href')).searchParams.get('state'), query.get('state'))
  await click(page, 'Cancel')
  await link.waitFor({ state: 'hidden' })
  await click(editor, 'Close')
  assert.equal(await toggle(page).count(), 0)
  const trace = events(home)
  for (const endpoint of ['authorization_code', 'refresh_token', 'revoke']) {
    assert.equal(trace.filter(e => e.endpoint === endpoint).length, 1)
  }
  // Only initial authorization discovers models, including across restarts and local catalog imports.
  // 首次授权后，即使重启宿主、导入本地清单，也不应再次拉取账号模型。
  assert.equal(trace.filter(e => e.endpoint === 'models').length, 1)
  assert.deepEqual(trace.filter(e => e.endpoint === 'unexpected'), [])
}

export function checkPicker(page, present) {
  if (present) return row(page).waitFor()
  return row(page).waitFor({ state: 'hidden' })
}

export async function enableFixtureAccess(page) {
  await click(page, 'Access mode, current: Workspace Write')
  await page.getByText('Full access', { exact: true }).click()
  await page.getByText('I understand the risks and want to continue', { exact: true }).click()
  await click(page, 'Enable Full access')
  await page.getByRole('button', { name: 'Access mode, current: Full access' }).waitFor()
}
