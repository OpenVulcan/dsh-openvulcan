import { copyFile, mkdir, readFile } from 'node:fs/promises'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import './versions.mjs'

const stage = 'dist/package'
await mkdir(stage + '/lib', { recursive: true })
for (const file of ['package.json', 'cordis.patch.yml', 'lib/index.js', 'lib/client.js']) {
  await copyFile('packages/openvulcan/' + file, stage + '/' + file)
}
for (const file of ['README.md', 'LICENSE']) await copyFile(file, stage + '/' + file)
const [pkg] = JSON.parse(execSync('npm pack --json --ignore-scripts --pack-destination ..', {
  cwd: stage, encoding: 'utf8',
}))
const archive = 'dist/' + pkg.filename
console.log(archive, createHash('sha256').update(await readFile(archive)).digest('hex'))
