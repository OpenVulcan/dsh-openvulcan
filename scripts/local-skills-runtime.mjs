// Opt-in only for unreleased package verification. Reuse the installed dependencies
// of the runtime checkout without changing this project's registry pin or lockfile.
// 仅供未发布包验证。使用运行时仓库已装依赖，保持当前项目的线上版本和锁文件不变。
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'

const root = process.env.OV_SKILLS_RUNTIME
if (!root) throw new Error('Set OV_SKILLS_RUNTIME to the unpacked vulcanskills package directory.')
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
if (pkg.name !== 'vulcanskills') throw new Error('Expected the vulcanskills npm package.')
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('vulcanskills/')) {
      const subpath = specifier.slice('vulcanskills'.length)
      const entry = pkg.exports['.' + subpath] ?? (subpath.startsWith('/assets/') && '.' + subpath)
      if (!entry) throw new Error('Unknown VulcanSkills export: ' + specifier)
      return { url: pathToFileURL(resolve(root, entry)).href, shortCircuit: true }
    }
    return next(specifier, context)
  },
})
