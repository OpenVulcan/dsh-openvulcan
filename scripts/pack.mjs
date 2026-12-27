import { cp, copyFile, mkdir, readdir, readFile } from 'node:fs/promises'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import './versions.mjs'

const stage = 'dist/package'
await mkdir(stage + '/lib', { recursive: true })
for (const file of ['package.json', 'cordis.patch.yml', 'lib/index.js', 'lib/models.js', 'lib/theme.js', 'lib/environment.js', 'lib/client.js']) {
  await copyFile('packages/openvulcan/' + file, stage + '/' + file)
}
await cp('packages/openvulcan/icons', stage + '/icons', { recursive: true })
const locale = 'packages/openvulcan/locale'
await cp(locale, stage + '/locale', { recursive: true })
// Node can retain the pre-0.1.23 exports map for the lifetime of a running DSH host.
// 热升级时旧进程仍会按原导出路径扫描主控语言包。兼容目录只从正式词典生成。
await mkdir(stage + '/locale/control', { recursive: true })
for (const file of await readdir(locale, { withFileTypes: true })) {
  if (file.isFile() && file.name.endsWith('.json')) {
    await copyFile(locale + '/' + file.name, stage + '/locale/control/' + file.name)
  }
}
for (const file of ['README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) await copyFile(file, stage + '/' + file)
const [pkg] = JSON.parse(execSync('npm pack --json --ignore-scripts --pack-destination ..', {
  cwd: stage, encoding: 'utf8',
}))
const archive = 'dist/' + pkg.filename
console.log(archive, createHash('sha256').update(await readFile(archive)).digest('hex'))
