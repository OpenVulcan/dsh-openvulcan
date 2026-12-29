import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { archive, primaryName, runtimeName } from './package-names.mjs'

// Only the isolated fixture's dependency spec is changed. DSH still performs its
// own pnpm version lookup, compatibility check, and navigation to the installed bundle.
// 仅模拟测试目录的安装来源。版本查询、兼容性判断和插件导航都走宿主。
export async function checkUpdates({ cli, home, web, browser, button, modelButton, manifest }) {
  let name
  let latest
  const seen = new Set()
  const server = createServer((req, res) => {
    const requested = decodeURIComponent(req.url.slice(1))
    seen.add(requested)
    if (requested !== name) return res.writeHead(404).end()
    const versions = Object.fromEntries([manifest.version, latest].map(version => [version, {
      name, version, dsh: { bundle: manifest.dsh.bundle }, engines: manifest.engines,
      dist: { tarball: 'http://127.0.0.1/never-requested.tgz' },
    }]))
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify({ name, versions, 'dist-tags': { latest },
      time: Object.fromEntries(Object.keys(versions).map(version => [version, new Date().toISOString()])) }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const profile = path.join(home, 'profiles/web')
    const pkg = path.join(profile, 'package.json')
    const registry = 'http://127.0.0.1:' + server.address().port + '/'
    for (const [index, bundle] of [primaryName, runtimeName].entries()) {
      name = bundle
      latest = '99.0.' + (index + 1)
      seen.clear()
      const file = path.resolve('dist', archive({ name, version: manifest.version }))
      cli('plugin', '--profile', 'web', 'add', 'file:' + file.replaceAll('\\', '/'))
      const config = JSON.parse(readFileSync(pkg))
      config.dependencies[name] = manifest.version
      writeFileSync(pkg, JSON.stringify(config))
      writeFileSync(path.join(profile, 'cordis.patch.yml'), JSON.stringify([
        { id: 'plugin-manager', config: { registry, fallbackRegistries: [] } },
        { id: 'openvulcan-models', name: runtimeName, config: { skin: index ? 'dsh' : 'vulcan-light' } },
      ]))
      await web(browser, async page => {
        await button(page, 'Continue').click({ timeout: 35000 })
        await modelButton(page).waitFor({ timeout: 35000 })
        const badge = page.locator('[data-ov-update]')
        await badge.waitFor({ timeout: 30000 })
        assert((await badge.innerText()).includes(latest))
        assert.deepEqual([...seen], [name])
        if (!index) {
          const repo = await page.locator('[data-ov-status] a').boundingBox()
          const badgeBox = await badge.boundingBox()
          assert(badgeBox.x + badgeBox.width < repo.x)
          await page.locator('[data-ov-status]').screenshot({ path: path.join(home, 'update-vulcan.png') })
          await page.setViewportSize({ width: 920, height: 800 })
          await badge.locator('span').waitFor({ state: 'hidden' })
          await badge.click({ trial: true })
          await page.setViewportSize({ width: 1260, height: 800 })
        } else {
          await page.locator('[data-ov-native-update]').screenshot({ path: path.join(home, 'update-native.png') })
        }
        await badge.click()
        await button(page, 'Update to ' + latest).waitFor()
        // The native narrow layout moves package metadata to a separate tab.
        // 原生窄布局将包信息收进独立页签，页头的更新按钮始终可见。
        assert.equal(await page.locator('[data-package-info] [data-plugin-name]').textContent(), name)
        assert.equal(await page.getByRole('dialog').count(), 0)
        await page.screenshot({ path: path.join(home, 'update-page-' + index + '.png') })
        console.log('Registry version and update destination verified:', name)
      })
      if (!index) {
        config.dependencies[name] = 'file:' + file.replaceAll('\\', '/')
        writeFileSync(pkg, JSON.stringify(config))
        cli('plugin', '--profile', 'web', 'remove', name)
      }
    }
  } finally { server.close() }
}
