import { checkCompatibility, official, target, packageName } from 'vulcanskills/core'
import { cp, copyFile, mkdir, mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { primaryName, runtimeName } from './package-names.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import './versions.mjs'
import { resources, verifyDubias } from './sync-dubias.mjs'

const dubias = await verifyDubias()
assert.deepEqual(JSON.parse(await readFile('packages/openvulcan/lib/dubias.json', 'utf8')), dubias, 'Rebuild after syncing Dubias')
for (const [file, sha] of Object.entries(dubias.files)) {
  assert.equal(createHash('sha256').update(await readFile('packages/openvulcan/lib/' + file)).digest('hex'), sha)
}

const output = process.argv.includes('--local') ? 'dist/local/embedded' : 'dist'
await mkdir(output, { recursive: true })
const stage = await mkdtemp(output + '/.package-')
await mkdir(stage + '/lib', { recursive: true })
for (const file of ['package.json', 'cordis.patch.yml', 'lib/index.js', 'lib/models.js', 'lib/detection.js', 'lib/detection-worker.mjs', ...resources.map(file => 'lib/' + file), 'lib/theme.js', 'lib/environment.js', 'lib/project-groups.js', 'lib/usage.js', 'lib/optimization.js', 'lib/optimization-worker.js', 'lib/git.js', 'lib/archive.js', 'lib/collaboration.js', 'lib/memory.js', 'lib/notifications.js', 'lib/skills.js', 'lib/node-worker.mjs', 'lib/python-worker.py', 'lib/client.js']) {
  await copyFile('packages/openvulcan/' + file, stage + '/' + file)
}
await cp('packages/openvulcan/icons', stage + '/icons', { recursive: true })
// Local test builds can install the universal skill without contacting npm.
// 本地验证包带已校验的多平台归档，用户点击安装后才激活技能。
if (process.argv.includes('--local')) {
  const root = process.env.OV_SKILLS_DIR ?? 'dist/local/skills'
  await mkdir(stage + '/lib/official', { recursive: true })
  const only = process.env.OV_SKILLS_ONLY
  const files = new Set(await readdir(root))
  const entries = official.filter(item => item.targets.includes(target) &&
    (only ? item.id === only : !item.host || files.has(item.id + '.json')))
  if (only && !entries.length) throw new Error('Unsupported local skill: ' + only)
  for (const entry of entries) {
    const pin = JSON.parse(await readFile(root + '/' + entry.id + '.json', 'utf8'))
    if (pin.id !== entry.id || pin.name !== packageName(entry) ||
      !/^[a-z0-9_.-]+\.tgz$/.test(pin.file)) throw new Error('Invalid local skill pin.')
    checkCompatibility(pin.vulcanSkills, entry)
    const bytes = await readFile(root + '/' + pin.file)
    if ('sha512-' + createHash('sha512').update(bytes).digest('base64') !== pin.integrity) throw new Error('Skill archive changed.')
    const dest = stage + '/lib/official/' + entry.id
    await writeFile(dest + '.json', JSON.stringify(pin))
    await writeFile(dest + '.tgz', bytes)
  }
}
const locale = 'packages/openvulcan/locale'
await cp(locale, stage + '/locale', { recursive: true })
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) await copyFile(file, stage + '/' + file)

// npm displays one README. Keep translations, guides and images linked to the repository.
// npm 只展示一份首页，翻译、指南和图片都指向仓库。
const { private: sourceOnly, ...manifest } = JSON.parse(await readFile(stage + '/package.json', 'utf8'))
assert.equal(sourceOnly, true, 'Publish the assembled packages only')
const { repository } = manifest
const repo = repository.url.replace(/^git\+/, '').replace(/\.git$/, '')
const raw = repo.replace('github.com', 'raw.githubusercontent.com') + '/main'
function packageReadme(markdown, { overview = false } = {}) {
  // Keep the in-app overview readable offline, without fetching external screenshots.
  // 插件详情保留离线可读的正文，不加载外部截图。
  return markdown.replace(/\r\n/g, '\n')
    .replace(/(!\[[^\]\n]*\])\((docs\/screenshots\/[\w.-]+\.png)\)(\n\n)?/g, overview ? '' : `$1(${raw}/$2)$3`)
    .replace(/\]\((README\.[\w-]+\.md|docs\/[^)]+|LICENSE|THIRD_PARTY_NOTICES\.md)\)/g, `](${repo}/blob/main/$1)`)
    .replace('src="packages/', `src="${raw}/packages/`)
}
const readme = await readFile('README.md', 'utf8')
await writeFile(stage + '/README.md', packageReadme(readme))

// DSH renders its own title and selects the overview from the bundle locale.
// DSH 自行显示标题并按主控语言选择概述，省去网页页头和外部徽章。
const regional = { zh: 'zh-CN', pt: 'pt-BR' }
await mkdir(stage + '/locale/detail', { recursive: true })
// Node can retain the pre-0.1.23 exports map for the lifetime of a running DSH host.
// 热升级时旧进程仍会按原导出路径扫描主控语言包。兼容目录只从正式词典生成。
await mkdir(stage + '/locale/control', { recursive: true })
for (const file of await readdir(locale, { withFileTypes: true })) {
  if (!file.isFile() || !file.name.endsWith('.json')) continue
  const id = file.name.slice(0, -5)
  const page = id === 'en' ? readme : await readFile(`README.${regional[id] ?? id}.md`, 'utf8')
  const start = page.search(/^## /m)
  if (start < 0) throw new Error(`Missing README sections for ${id}`)
  const data = JSON.parse(await readFile(locale + '/' + file.name, 'utf8'))
  data.meta.detail = `locale/detail/${id}.md`
  await writeFile(stage + '/' + data.meta.detail, packageReadme(page.slice(start), { overview: true }))
  const target = stage + '/locale/' + file.name
  await writeFile(target, JSON.stringify(data, null, 2) + '\n')
  await copyFile(target, stage + '/locale/control/' + file.name)
}

async function pack(cwd, metadata) {
  await writeFile(cwd + '/package.json', JSON.stringify(metadata, null, 2) + '\n')
  const [pkg] = JSON.parse(execSync('npm pack --json --ignore-scripts --pack-destination ..', { cwd, encoding: 'utf8' }))
  assert.equal(pkg.name, metadata.name)
  assert.equal(pkg.version, manifest.version)
  const file = output + '/' + pkg.filename
  console.log(file, createHash('sha256').update(await readFile(file)).digest('hex'))
  return pkg
}

// Both bundles select the same loader entries. Ship the implementation
// inside the short package so installation never needs a second registry copy.
// 两个安装名都指向同一组加载条目。短包内置实现，安装时无需另行下载兼容包。
const bundle = await mkdtemp(output + '/.bundle-')
try {
  const { parse } = createRequire(new URL('../packages/openvulcan/package.json', import.meta.url))('yaml')
  const [patch] = parse(await readFile(stage + '/cordis.patch.yml', 'utf8'))
  for (const { name } of patch.insert) {
    assert(name === runtimeName || name.startsWith(runtimeName + '/'))
    assert(manifest.exports['.' + name.slice(runtimeName.length)])
  }
  const compat = await pack(stage, { ...manifest, name: runtimeName })
  const inner = 'node_modules/' + runtimeName
  await cp(stage, bundle + '/' + inner, { recursive: true })
  const files = ['cordis.patch.yml', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md', 'icons', 'locale']
  for (const file of files) await cp(stage + '/' + file, bundle + '/' + file, { recursive: true })
  await copyFile('index.js', bundle + '/index.js')
  const { main, exports, ...base } = manifest
  const primary = await pack(bundle, {
    ...base, name: primaryName, main: './index.js', files: [...files, 'index.js'], dsh: { bundle: manifest.dsh.bundle },
    dependencies: { ...manifest.dependencies, [runtimeName]: manifest.version },
    bundledDependencies: [runtimeName],
  })
  const packed = new Set(primary.files.map(file => file.path))
  assert(packed.has('index.js'), 'Missing primary entry point')
  for (const file of compat.files) assert(packed.has(inner + '/' + file.path), 'Missing bundled file: ' + file.path)
  const pair = [primary, compat].map(({ name, version, filename, integrity }) => ({ name, version, filename, integrity, dubias: dubias.commit }))
  await writeFile(output + '/dsh-pair.json', JSON.stringify(pair, null, 2) + '\n')
} finally {
  await rm(stage, { recursive: true, force: true })
  await rm(bundle, { recursive: true, force: true })
}
