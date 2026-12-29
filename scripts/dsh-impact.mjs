import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { versions } from './versions.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const [host, from = 'dsh-v' + versions[0], to = 'HEAD'] = process.argv.slice(2)
if (!host) throw new Error('Usage: node scripts/dsh-impact.mjs <DSH checkout> [base ref] [target ref]')
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true,
}).trimEnd()
const commit = ref => git(host, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}')
const base = commit(from)
const target = commit(to)

// Include type-only imports, lazy module names, injected UI packages and build-time source imports.
// 包括类型、延迟加载、客户端注入和构建期内嵌源码，不把整份开发依赖当作实际调用。
const uses = new Map()
const sources = git(root, 'ls-files', '-co', '--exclude-standard', '-z', '--', 'packages', 'scripts/build.mjs')
for (const file of sources.split('\0')) {
  if (!/\.(?:[cm]?[jt]sx?|patch\.yml)$/.test(file) && file !== 'packages/openvulcan/package.json') continue
  const path = join(root, file)
  if (!existsSync(path)) continue
  const text = readFileSync(path, 'utf8')
  for (const [name] of text.matchAll(/@(?:deepseek-ai|earendil-works)\/[\w-]+/g)) {
    if (!uses.has(name)) uses.set(name, new Set())
    uses.get(name).add(file)
  }
}

// Read both trees so a removed package or moved module still has an owner.
// 两端都读取，避免被删除或迁移的宿主包漏报。
const owners = new Map()
for (const ref of new Set([base, target])) {
  const rows = git(host, 'grep', '-E', '^[[:space:]]*"name":[[:space:]]*"@deepseek-ai/', ref,
    '--', 'packages/*/package.json', 'vendor/*/package.json', 'apps/*/package.json')
  for (const line of rows.split('\n')) {
    const m = line.match(/^[^:]+:(.+)\/package\.json:\s*"name":\s*"([^"]+)"/)
    if (m) owners.set(m[1], m[2])
  }
}
const changed = git(host, 'diff', '--no-renames', '--name-only', base, target, '--').split('\n').filter(Boolean)
const manifests = git(host, 'diff', '--no-renames', '--numstat', '-I', '^ *"version": ', base, target, '--',
  'packages/*/package.json', 'vendor/*/package.json', 'apps/*/package.json')
const files = changed.filter(f => /^(?:apps|packages|vendor)\/.*\/src\/.*\.(?:[cm]?[jt]sx?|css)$/.test(f) &&
  !/\.(?:test|spec|bench)\.[^.]+$/.test(f))
for (const line of manifests.split('\n').filter(Boolean)) files.push(line.split('\t')[2])
const byPackage = new Map()
const packageDir = file => file.split(/\/src\/|\/package\.json$/)[0]
for (const file of files) {
  const dir = packageDir(file)
  const name = owners.get(dir) ?? dir
  if (!byPackage.has(name)) byPackage.set(name, [])
  byPackage.get(name).push(file)
}

console.log(from, base.slice(0, 10), '→', to, target.slice(0, 10), '·', changed.length, 'changed files')
console.log('\nUpgrade guides and shared dependency changes')
for (const file of changed.filter(f => /^docs\/upgrade-guide\/.*\/guide\.md$/.test(f))) console.log(' ', file)
const shared = git(host, 'diff', '-U0', base, target, '--', 'package.json', 'pnpm-workspace.yaml')
for (const line of shared.split('\n')) {
  if (/^[+-] /.test(line) && [...uses.keys()].some(name => line.includes(name))) console.log(' ', line)
}
const styles = git(host, 'diff', '-U0', base, target, '--', 'packages/client/ui-theme/src/styles')
const tokens = { '+': new Set(), '-': new Set() }
for (const [, sign, name] of styles.matchAll(/^([+-])\s*(--dsw-[\w-]+)\s*:/gm)) tokens[sign].add(name)
for (const sign of ['+', '-']) {
  const other = tokens[sign === '+' ? '-' : '+']
  for (const name of tokens[sign]) if (!other.has(name)) console.log(' ', sign, name)
}
console.log('\nChanged direct dependencies → local consumers')
for (const [name, paths] of byPackage) {
  if (!uses.has(name)) continue
  console.log(' ', name, '(' + paths.length + ') →', [...uses.get(name)].join(', '))
}

// These boundaries also change without an import (host DOM, preset defaults, persistence, lifecycle).
// DOM、默认预设、持久化、生命周期可能在没有直接导入关系时变化。此清单只定位复核范围。
const indirect = [
  ['Theme and navigation', /\/(?:client|desktop|desktop-host)\//],
  ['Tools, skills and environment', /\/(?:shell|subprocess|preset|ptc-runtime|tool-registry-ptc|skills?|office-kit|tools|permission-presets|auto-review)\//],
  ['Accounts, models and files', /\/(?:account|llm|fs|file-operations|compaction|working-directory)\//],
  ['Usage and sessions', /\/(?:session|session-data|agent-loop|storage)\//],
  ['Activation and updates', /^(?:vendor\/|packages\/(?:boot|bundle)\/|apps\/cli\/)/],
]
console.log('\nReview indirect boundaries as applicable')
for (const [label, pattern] of indirect) {
  const hits = [...byPackage].filter(([, paths]) => paths.some(f => pattern.test(packageDir(f) + '/')))
  if (hits.length) console.log(' ', label, '→', hits.map(([name]) => name.replace(/^@deepseek-ai\/(?:dsh-)?/, '')).join(', '))
}
console.log('\nReview hints only. Check actual callers and unclassified upstream changes before selecting tests.')
