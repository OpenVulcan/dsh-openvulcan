import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { pageSize } from '../packages/git/contracts.ts'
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
  const remote = path.join(home, 'local-remote.git')
  git('init', '--bare', '-b', 'main', remote)
  git('remote', 'add', 'origin', remote)
  const external = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'remote update').trim()
  git('push', '--quiet', remote, external + ':refs/heads/main')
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
    const settingsButton = dialog.locator('[data-ovg=settings]')
    const interval = dialog.locator('[data-ovg=interval]')
    const fetchEnabled = dialog.locator('[data-ovg=autoFetch]')
    const fetchMinutes = dialog.locator('[data-ovg=fetch]')
    const save = dialog.locator('[data-ovg=save]')
    await settingsButton.click()
    assert.equal(await interval.inputValue(), '5')
    assert.equal(await fetchMinutes.inputValue(), '5')
    await interval.fill('10')
    await fetchMinutes.fill('1')
    await page.screenshot({ path: path.join(home, 'git-settings.png') })
    await save.click()
    await action('stage').waitFor()
    const started = Date.now()
    {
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
    const statusCount = () => calls().filter((name) => name === 'status').length
    const beforeWrites = statusCount()
    for (let i = 0; i < 20; i++) {
      writeFileSync(path.join(cwd, 'nested', 'file-' + i + '.txt'), String(i))
      writeFileSync(path.join(cwd, 'test.md'), 'revision-' + i)
      await page.waitForTimeout(300)
    }
    assert.equal(statusCount(), beforeWrites)
    await dialog.locator('pre').filter({ hasText: '+revision-19' }).waitFor({ timeout: 15000 })
    assert.equal(statusCount(), beforeWrites + 1)
    console.log('20 files plus 20 separate edits, 10s minimum, one additional git status')
    await dialog.locator('footer button').first().click()
    await dialog.getByText('nested/file-19.txt', { exact: true }).waitFor()
    const clean = statusCount()
    mkdirSync(path.join(cwd, 'dist'))
    writeFileSync(path.join(cwd, 'dist', 'build.js'), 'build')
    await dialog.locator('.ovg-info button').filter({ hasText: 'Pull 1' }).waitFor({ timeout: 75000 })
    assert.equal(git('rev-parse', 'origin/main').trim(), external)
    assert.notEqual(git('rev-parse', 'HEAD').trim(), external)
    assert.equal(calls().filter((x) => x === 'fetch').length, 1)
    assert.equal(statusCount(), clean + 1)
    console.log(
      'Visible automatic Fetch updated only tracking ref after',
      Math.round((Date.now() - started) / 1000),
      'seconds',
    )
    await settingsButton.click()
    assert.equal(await interval.inputValue(), '10')
    await fetchMinutes.fill('')
    await fetchEnabled.uncheck()
    await interval.fill('1')
    await save.click()
    await settingsButton.click()
    assert(!(await fetchEnabled.isChecked()))
    await save.click()
    await action('stage').waitFor()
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
    git('commit', '--allow-empty', '-m', 'outside')
    await dialog.getByText('outside', { exact: true }).waitFor()
    const graph = dialog.locator('.ovg-graph')
    const detail = graph.locator('[data-ovg=commit-detail]')
    const graphRow = (id) => graph.locator('[data-commit="' + id + '"]')
    const graphScope = graph.locator('[data-ovg=graph-scope]')
    const tip = git('rev-parse', 'HEAD').trim()
    const parent = git('rev-parse', 'HEAD^').trim()
    const commit = (base, title) => git('commit-tree', 'HEAD^{tree}', '-p', base, '-m', title).trim()
    const feature = commit(commit(parent, 'Record file changes'), 'Keep branch labels in sync')
    const merge = git(
      'commit-tree',
      'HEAD^{tree}',
      '-p',
      tip,
      '-p',
      feature,
      '-m',
      'Merge branch previews',
      '-m',
      'Keep the graph up to date.',
    ).trim()
    git('update-ref', 'refs/heads/topic/labels', feature)
    git('update-ref', 'refs/heads/main', merge, tip)
    git('tag', 'v1.0', parent)
    await graphRow(merge).locator('[data-kind=head]').waitFor()
    await graphRow(parent).locator('[data-kind=tag]').waitFor()
    await graphRow(external).locator('[data-kind=remote]').waitFor()
    await graphRow(merge).click()
    await detail.getByText('Keep the graph up to date.', { exact: true }).waitFor()
    assert.equal(await detail.locator('dd button').count(), 2)
    await page.screenshot({ path: path.join(home, 'git-graph.png') })
    await detail.locator('button[title="' + feature + '"]').click()
    await detail.getByText(feature, { exact: true }).waitFor()
    await graphRow(feature).click()
    await graphScope.selectOption('current')
    await graphRow(merge).waitFor()
    assert.equal(await graphRow(external).count(), 0)
    await graphScope.selectOption('all')
    await graphRow(external).waitFor()
    git('branch', 'branch-without-head-change', feature)
    await graphRow(feature).getByText('branch-without-head-change', { exact: true }).waitFor()
    const reads = () => calls().filter((name) => name === 'log').length
    await page.waitForTimeout(1200)
    const beforeEdit = reads()
    writeFileSync(path.join(cwd, 'test.md'), 'only a working tree edit')
    await page.waitForTimeout(1400)
    assert.equal(reads(), beforeEdit)
    assert.equal(git('rev-parse', 'HEAD').trim(), merge)
    console.log('Commit graph: merge, tag, remote, parent navigation, scope, new ref and file-only cache verified')
    // Fill a second page on an unrelated older branch without touching the current checkout.
    // 用较早的独立分支填充第二页，不改变当前检出内容。
    const past = Array.from(
      { length: pageSize },
      (_, i) =>
        'commit refs/heads/earlier\ncommitter Test <testing@example.invalid> ' +
        (1700000000 + i) +
        ' +0000\ndata 1\nx\n\n',
    ).join('')
    execFileSync('git', ['fast-import', '--quiet'], { cwd, input: past + 'done\n', windowsHide: true })
    const older = graph.locator('[data-ovg=graph-next]')
    await older.click()
    await graph.locator('[data-commit]').first().waitFor()
    const secondPage = await graph.locator('[data-commit]').count()
    assert(secondPage > 0 && secondPage < pageSize)
    const readsAfterPaging = reads()
    await graph.locator('[data-ovg=graph-prev]').click()
    await graphRow(merge).waitFor()
    assert.equal(reads(), readsAfterPaging)
    console.log('Commit graph: paged history and cached previous page verified')
    await action('branches').click()
    await dialog.locator('input').waitFor()
    git('branch', 'external-branch')
    await dialog.getByText('external-branch', { exact: true }).waitFor()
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
    writeFileSync(path.join(cwd, 'test.md'), 'native-refresh')
    await page.getByText('native-refresh', { exact: false }).first().waitFor({ timeout: 15000 })
    await settings(page)
    await button(page, 'General').click()
    await page.locator('[data-ov-choice=vulcan-light]').click()
    await page.locator('html[data-ov-skin=vulcan-light]').waitFor()
    await closeSettings(page)
    await sessionPanel.click()
    await page.locator('[data-ov-git=active]:visible').first().click()
    await action('stage').waitFor()
    await page.screenshot({ path: path.join(home, 'git-vulcan.png') })
    await action('history').click()
    await graphRow(merge).waitFor()
    await page.screenshot({ path: path.join(home, 'git-graph-vulcan.png') })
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
