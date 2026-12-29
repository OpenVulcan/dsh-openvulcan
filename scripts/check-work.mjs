import { runtimeName } from './package-names.mjs'
import { ManagedSkills } from 'vulcanskills/core'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { versions } from './versions.mjs'

const [version] = versions
const pkg = JSON.parse(readFileSync('packages/openvulcan/package.json', 'utf8'))
const host = path.resolve('.matrix', version, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const bundles = [path.resolve(process.argv[2])]
const fixtures = path.resolve(process.argv[3])
assert(process.env.DSH_PRIMARY_RUNTIME && existsSync(path.join(process.env.DSH_PRIMARY_RUNTIME, 'runtime.json')))
for (const file of [host, ...bundles]) assert(existsSync(file), 'Missing: ' + file)

// Windows ACL confinement requires a local volume for both workspace and temp files.
// Windows ACL 沙箱的工作区和临时文件都使用本地卷。
const parent = realpathSync(process.platform === 'win32' ? process.env.LOCALAPPDATA : tmpdir())
const home = mkdtempSync(path.join(parent, 'dsh-work-'))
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
  DSH_PRIMARY_RUNTIME: process.env.DSH_PRIMARY_RUNTIME,
})
const options = { cwd, env, windowsHide: true }
const node = process.env.MATRIX_NODE || process.execPath
function cli(...args) {
  return execFileSync(node, [host, ...args], { ...options, encoding: 'utf8', timeout: 120_000 })
}
writeFileSync(path.join(home, 'cordis.patch.yml'), JSON.stringify([{ id: 'workspace-controller', config: { documentsDirectory: home } }]))
cli('web', '--dump-config')
for (const file of bundles) cli('plugin', '--profile', 'web', 'add', 'file:' + file.replaceAll('\\', '/'))
cpSync(fixtures, cwd, { recursive: true })
const base = path.join(home, 'profiles/web/node_modules', pkg.name, 'node_modules', runtimeName)
const store = new ManagedSkills([], env.VULCANSKILLS_HOME, path.join(base, 'lib/official'))
const release = (await store.official()).find(item => item.id === 'openvulcan.work')
assert(release && !release.installed)
assert.equal(release.offline, !process.argv.includes('--online'), 'Expected the selected Work installation source')
const record = await store.installLatest(release.id)
const skill = await store.open(record)
console.log('Explicit installation:', record.name, record.version, skill.tools.size)
assert([...skill.tools.values()].every(binding => binding.tool.invocation === 'implicit'))
const patch = path.join(home, 'probe.patch.yml')
// Web test profile with the real desktop payload, without changing the desktop profile.
// Web 隔离配置使用桌面端真实运行环境，不触碰正式桌面配置。
const noOffice = process.argv.includes('--without-office')
const patches = noOffice ? [{ id: 'skill-office', disabled: true }] : []
writeFileSync(patch, JSON.stringify([...patches, { insert: [
  { id: 'work-dependencies', name: '@deepseek-ai/dsh-tool-workspace-dependencies', config: { source: env.DSH_PRIMARY_RUNTIME } },
  { id: 'work-test', name: new URL('../tests/work-probe.mjs', import.meta.url).href, config: { noOffice } },
] }]))
const child = spawn(node, [host, '--profile', 'web', '--patch', patch, '--host', '127.0.0.1', '--port', '0', '--no-open'],
  { ...options, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
let result
const timeout = setTimeout(() => child.kill(), 300_000)
try {
  await new Promise((resolve, reject) => {
    child.on('message', message => {
      if (message?.type !== 'work-probe') return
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
cli('plugin', '--profile', 'web', 'remove', pkg.name)
console.log('DSH', version, pkg.name, noOffice ? 'basic operations without Office passed.' : 'policy and uninstall passed.')
const profile = realpathSync(home)
assert(path.dirname(profile) === parent && /^dsh-work-[a-z0-9]{6}$/i.test(path.basename(profile)))
rmSync(profile, { recursive: true, force: true, maxRetries: 4 })
