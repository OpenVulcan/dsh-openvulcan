import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { archive, primaryName, runtimeName } from './package-names.mjs'

const { parse, stringify } = createRequire(new URL('../packages/openvulcan/package.json', import.meta.url))('yaml')

export async function checkPackages({ cli, web, home, browser, button, modelButton, settings, manifest }) {
  const profile = path.join(home, 'profiles/web')
  const patch = path.join(profile, 'cordis.patch.yml')
  const installed = name => JSON.parse(readFileSync(path.join(profile, 'node_modules', name, 'package.json')))
  const add = (name, version = manifest.version) => {
    const file = path.resolve('dist', archive({ name, version }))
    const spec = name === primaryName ? name : name + '@' + version
    const source = process.env.OV_PUBLIC_PACKAGES === '1' ? spec : 'file:' + file.replaceAll('\\', '/')
    cli('plugin', '--profile', 'web', 'add', source)
    assert.equal(installed(name).version, version)
  }
  const remove = name => cli('plugin', '--profile', 'web', 'remove', name)
  const active = (...names) => {
    const rows = JSON.parse(readFileSync(path.join(profile, 'package.json'))).dsh.profile.bundles
    assert.deepEqual(rows.filter(n => n === primaryName || n === runtimeName), names)
  }
  let initial = true
  const verify = async (...names) => {
    active(...names)
    await web(browser, async page => {
      if (initial) await button(page, 'Continue').click({ timeout: 35000 })
      initial = false
      await modelButton(page).waitFor({ timeout: 35000 })
      await page.locator('html[data-ov-skin="vulcan-light"]').waitFor()
      assert.equal(await page.locator('[data-ov-rail]').count(), 1)
      await settings(page)
      for (const label of ['VulcanSkills', 'Environment variables', 'Project groups', ...(installed(names[0]).version === manifest.version ? ['Usage statistics', 'Archive management', 'Session optimization'] : [])]) {
        assert.equal(await button(page.locator('[data-ov-settings]'), label).count(), 1, label)
      }
    })
    const saved = parse(readFileSync(patch, 'utf8')).filter(row => row.id === 'openvulcan-models')
    assert.equal(saved.length, 1)
    assert.equal(saved[0].config.skin, 'vulcan-light')
    assert.equal(saved[0].config.readingWidth, 'wide')
    console.log('Active with retained settings:', names.join(' + '))
  }
  add(runtimeName, process.env.OV_UPGRADE_FROM || manifest.version)
  const rows = parse(readFileSync(patch, 'utf8')) ?? []
  rows.push({ id: 'openvulcan-models', name: runtimeName, config: { skin: 'vulcan-light', readingWidth: 'wide' } })
  writeFileSync(patch, stringify(rows))
  await verify(runtimeName)
  if (process.env.OV_UPGRADE_FROM) {
    add(runtimeName)
    await verify(runtimeName)
  }
  add(primaryName)
  await verify(runtimeName, primaryName)
  remove(runtimeName)
  await verify(primaryName)
  add(runtimeName)
  await verify(primaryName, runtimeName)
  remove(primaryName)
  await verify(runtimeName)
  remove(runtimeName)
  active()
  assert(!cli('web', '--dump-config').includes(runtimeName))
  // Reinstall by the bare name with only the original user patch remaining.
  // 只保留旧版用户补丁，再单独安装短包。
  add(primaryName)
  await verify(primaryName)
  remove(primaryName)
  active()
  console.log('Both installation orders and removals passed')
}
