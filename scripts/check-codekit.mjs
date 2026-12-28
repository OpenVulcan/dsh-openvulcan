import { ManagedSkills } from '@openvulcan/vulcan-skills/core'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { versions } from './versions.mjs'

const [version] = versions
const pkg = JSON.parse(readFileSync('packages/openvulcan/package.json', 'utf8'))
const archive = p => p.name.slice(1).replace('/', '-') + '-' + p.version + '.tgz'
const host = path.resolve('.matrix', version, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const kitOnly = process.argv[2] === '--codekit-only'
const bundles = [path.resolve((!kitOnly && process.argv[2]) || path.join('dist', archive(pkg)))]
for (const file of [host, ...bundles]) assert(existsSync(file), 'Missing: ' + file)

// Windows ACL confinement requires a local volume for both workspace and temp files.
// Windows ACL 沙箱的工作区和临时文件都使用本地卷。
const home = mkdtempSync(path.join(process.platform === 'win32' ? process.env.LOCALAPPDATA : tmpdir(), 'dsh-codekit-'))
console.log('Isolated DSH profile:', home)
const cwd = path.join(home, 'workspace')
const tmp = path.join(home, 'tmp')
mkdirSync(cwd)
mkdirSync(tmp)
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^DSH_|^DEEPSEEK_|^npm_|(?:KEY|SECRET|TOKEN|PASSWORD)$/i.test(key)))
Object.assign(env, {
  DSH_HOME: home, DSH_AGENTS_HOME: path.join(home, 'agents'), DSH_TELEMETRY_MODE: 'DISABLED',
  VULCANSKILLS_HOME: path.join(home, 'skills'), TMP: tmp, TEMP: tmp, TMPDIR: tmp,
  pnpm_config_package_import_method: 'copy',
  OV_CODEKIT_PROBE_ONLY: kitOnly ? '1' : '0',
})
const options = { cwd, env, windowsHide: true }
const node = process.env.MATRIX_NODE || process.execPath
function cli(...args) {
  return execFileSync(node, [host, ...args], { ...options, encoding: 'utf8', timeout: 120_000 })
}
writeFileSync(path.join(home, 'cordis.patch.yml'), JSON.stringify([{ id: 'workspace-controller', config: { documentsDirectory: home } }]))
cli('web', '--dump-config')
for (const file of bundles) cli('plugin', '--profile', 'web', 'add', 'file:' + file.replaceAll('\\', '/'))
const base = path.join(home, 'profiles/web/node_modules', pkg.name)
const store = new ManagedSkills([], env.VULCANSKILLS_HOME, path.join(base, 'lib/official'))
const release = (await store.official()).find(item => item.id === 'openvulcan.codekit')
assert(release && !release.installed)
const record = await store.installLatest(release.id)
console.log('Explicit installation:', record.name, record.version)
assert.equal((await store.open(record)).tools.size, 7)
if (!kitOnly) await store.install(path.resolve('tests/fixtures/echo'))
const patch = path.join(home, 'probe.patch.yml')
writeFileSync(patch, JSON.stringify([{ insert: [{ id: 'codekit-test', name: new URL('../tests/codekit-probe.mjs', import.meta.url).href }] }]))
writeFileSync(path.join(home, 'outside.ts'), 'export const outside = 42')
const child = spawn(node, [host, '--profile', 'web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'],
  { ...options, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
let result
const timeout = setTimeout(() => child.kill(), 300_000)
try {
  await new Promise((resolve, reject) => {
    child.on('message', message => {
      if (message?.type !== 'codekit-probe') return
      result = message
      child.send('stop-probe')
      setTimeout(() => child.kill(), 8000).unref()
    })
    child.once('error', reject)
    child.once('close', resolve)
  })
  assert(result?.ok, result?.error || 'Host stopped before completing the probe.')
} finally {
  clearTimeout(timeout)
}
const plugins = [pkg.name]
for (const name of plugins) cli('plugin', '--profile', 'web', 'remove', name)
console.log('DSH', version, plugins.join(', '), 'policy and uninstall passed.')
