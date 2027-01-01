import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { checkGitScope } from './git-scope.mjs'
import { seed } from './archive-check.mjs'

export async function checkGit({ home, host, browser, web, button, modelButton, settings, closeSettings }) {
  await checkGitScope(host)
  const profile = path.join(home, 'profiles/web/package.json')
  const original = JSON.parse(readFileSync(profile))
  const official = '@deepseek-ai/dsh-experimental-forge-bundle'
  original.dsh.profile.bundles.splice(-1, 0, official)
  writeFileSync(profile, JSON.stringify(original, null, 2))
  const active = () => JSON.parse(readFileSync(profile)).dsh.profile.bundles.includes(official)
  await web(browser, async (page) => {
    await button(page, 'Continue').click({ timeout: 35000 })
    await modelButton(page).waitFor({ timeout: 35000 })
    await page.getByText('Code review', { exact: true }).first().waitFor()
    await page.waitForFunction(async () => {
      const r = await fetch('/api/openvulcan/git', {
        method: 'POST',
        headers: { 'x-openvulcan': '1' },
        body: '{"action":"state"}',
      })
      return r.ok && (await r.json()).phase === 'active'
    })
    assert(!active())
  })
  await seed(home, host)
  const file = path.join(home, 'storages', 'workspace.json')
  const state = JSON.parse(readFileSync(file))
  state.global.archivedSessionIds = []
  writeFileSync(file, JSON.stringify(state))
  const cwd =
    state.tables.environments[state.tables.workspaces[state.global.defaultWorkspaceId].defaultEnvironmentId]
      .resources[0].path
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' })
  git('init', '-b', 'main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'testing@example.invalid')
  writeFileSync(path.join(cwd, 'test.md'), 'initial')
  git('add', 'test.md')
  git('commit', '-m', 'initial')
  git('remote', 'add', 'origin', path.join(home, 'local-remote.git'))
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('branch', '--set-upstream-to=origin/main', 'main')
  mkdirSync(path.join(cwd, 'nested'))
  writeFileSync(path.join(cwd, 'test.md'), 'second')
  writeFileSync(path.join(home, 'git-trace.jsonl'), '')
  return web(browser, async (page) => {
    await page
      .getByText(/^(Current notes|Untitled)$/)
      .first()
      .click({ timeout: 35000 })
    await button(page, 'Access mode, current: Workspace Write').click()
    await page.getByText('Read Only', { exact: true }).first().click()
    await button(page, 'Access mode, current: Read Only').waitFor()
    const sessionPanel = page.getByText('Session panel', { exact: true }).first()
    await sessionPanel.click()
    await page.locator('[data-forge-local]').first().waitFor()
    assert.equal(await page.locator('[data-forge-local]').count(), 1)
    const trace = path.join(home, 'git-trace.jsonl')
    const calls = () =>
      existsSync(trace)
        ? readFileSync(trace, 'utf8')
            .split(/\r?\n/)
            .filter(Boolean)
            .map((x) => JSON.parse(x))
            .filter((x) => x.event === 'cmd_name')
            .map((x) => x.name)
        : []
    const first = calls()
    assert.deepEqual(first, ['rev-parse', 'remote'])
    for (let i = 0; i < 3; i++) {
      await sessionPanel.click()
      await sessionPanel.click()
      await page.locator('[data-forge-local]').first().waitFor()
    }
    await sessionPanel.click()
    await page
      .locator('[data-slot=sidebar]')
      .getByText(/^(Release notes|Untitled)$/)
      .first()
      .click()
    await page.locator('[data-slot=sidebar]').getByText('Release notes', { exact: true }).first().waitFor()
    await sessionPanel.click()
    await page.locator('[data-forge-local]').first().waitFor()
    await sessionPanel.click()
    await page.locator('[data-slot=sidebar]').getByText('Current notes', { exact: true }).first().click()
    await sessionPanel.click()
    await page.locator('[data-forge-local]').first().waitFor()
    await page.waitForTimeout(1000)
    console.log('Git startup, revisit and idle', first, calls().slice(first.length))
    assert.deepEqual(calls().slice(first.length), [])
    await page.locator('[data-ov-git=active]:visible').first().click()
    const dialog = page.locator('dialog.ovg')
    const action = (name) =>
      (name === 'stage' ? dialog.locator('.ovg-line').filter({ hasText: 'test.md' }) : dialog)
        .locator('[data-action=' + name + ']')
        .first()
    await action('stage').waitFor()
    if (process.platform !== 'linux') {
      const item = dialog.getByText('nested/change.txt', { exact: true })
      await page.waitForTimeout(500)
      for (let i = 0; i < 30; i++) writeFileSync(path.join(cwd, 'nested/change.txt'), String(i))
      await item.waitFor()
      await page.waitForTimeout(500)
      assert.equal(calls().filter((name) => name === 'status').length, 2)
    }
    await page.screenshot({ path: path.join(home, 'git.png') })
    await dialog.getByText('test.md', { exact: true }).click()
    await dialog.locator('pre').filter({ hasText: '+second' }).waitFor()
    await dialog.locator('footer button').first().click()
    await action('stage').click()
    await action('unstage').waitFor()
    assert.equal(git('diff', '--cached', '--name-only').trim(), 'test.md')
    await action('unstage').click()
    await action('stage').click()
    await action('unstage').waitFor()
    await dialog.locator('textarea').fill('Second revision')
    await action('commit').click()
    await action('confirm').click()
    await action('history').click()
    await dialog.getByText('Second revision', { exact: true }).waitFor()
    assert.equal(git('log', '-1', '--format=%s').trim(), 'Second revision')
    await action('branches').click()
    await dialog.locator('input').fill('test-branch')
    await dialog.getByText('Create & switch', { exact: true }).click()
    await action('confirm').click()
    await dialog
      .locator('strong')
      .getByText('test-branch', { exact: true })
      .or(dialog.locator('.ovg-info strong').filter({ hasText: 'test-branch' }))
      .first()
      .waitFor()
    await dialog.getByLabel('Close').first().click()
    await button(page, 'Access mode, current: Read Only').waitFor()
    writeFileSync(path.join(cwd, 'test.md'), 'review-this')
    await page.locator('[data-forge-local] button').first().click()
    await page.locator('[data-ov-git=active]').last().waitFor()
    await page.locator('button[data-forge-scope]').first().click()
    await page.getByText('Uncommitted', { exact: true }).first().click()
    await page.getByText('review-this', { exact: false }).first().waitFor()
    await page.screenshot({ path: path.join(home, 'git-review.png') })
    await settings(page)
    await button(page, 'General').click()
    await page.locator('[data-ov-choice=vulcan-light]').click()
    await page.locator('html[data-ov-skin=vulcan-light]').waitFor()
    await closeSettings(page)
    await sessionPanel.click()
    await page.locator('[data-ov-git=active]:visible').first().click()
    await action('stage').waitFor()
    await page.screenshot({ path: path.join(home, 'git-vulcan.png') })
    await dialog.getByLabel('Close').first().click()
    await button(page, 'Plugins').click()
    const row = page.locator('[data-plugin-row$=":openvulcan-git"]')
    if (!(await row.isVisible()))
      await page
        .getByText(/OpenVulcan/i)
        .first()
        .click()
    for (const enabled of [false, true]) {
      await row.getByRole('switch', { checked: !enabled }).click()
      await row.getByRole('switch', { checked: enabled }).waitFor()
      await page.waitForTimeout(1800)
      assert.equal(active(), !enabled)
      assert.equal(await page.getByText('Code review', { exact: true }).count(), 1)
    }
    await page.getByText('Change requests & worktrees', { exact: true }).first().click()
    await page.getByText('Enable', { exact: true }).first().click()
    await page.waitForTimeout(1700)
    assert(active())
    await page.getByText('OpenVulcan', { exact: true }).first().click()
    await row.getByRole('switch', { checked: false }).waitFor()
    console.log('Verified read-only session, stage, commit, branches, review, both themes and ownership handoff')
  })
}
