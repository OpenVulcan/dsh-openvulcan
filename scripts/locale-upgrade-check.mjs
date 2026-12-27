import assert from 'node:assert/strict'
import { copyFileSync, cpSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Exercise both the warm Node resolver and the on-disk package used by DSH.
// 固定旧版本的导出契约，用同一进程解析升级前后的资源，不依赖旧安装包。
export async function checkLocaleUpgrade(root, installed, name) {
  const pkg = join(root, 'node_modules', name)
  const legacy = join(pkg, 'locale/control')
  mkdirSync(legacy, { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, exports: { './locale/*.json': './locale/control/*.json' } }))
  writeFileSync(join(legacy, 'en.json'), '{}')
  const probe = join(root, 'resolve.mjs')
  writeFileSync(probe, 'export const resolve = specifier => import.meta.resolve(specifier)')
  const { resolve } = await import(pathToFileURL(probe).href)
  const locale = file => fileURLToPath(resolve(name + '/locale/' + file))
  assert.equal(dirname(locale('en.json')), legacy)

  renameSync(pkg, join(root, 'previous'))
  mkdirSync(pkg)
  copyFileSync(join(installed, 'package.json'), join(pkg, 'package.json'))
  cpSync(join(installed, 'locale'), join(pkg, 'locale'), { recursive: true })
  const current = join(installed, 'locale')
  const files = dir => readdirSync(dir).filter(file => file.endsWith('.json')).sort()
  const resolved = dirname(locale('en.json'))
  assert.deepEqual(files(resolved), files(current))
  for (const file of files(current)) {
    const expected = readFileSync(join(current, file))
    assert.deepEqual(readFileSync(locale(file)), expected)
    assert.deepEqual(readFileSync(join(legacy, file)), expected)
  }
  console.log('In-process locale upgrade passed')
}
