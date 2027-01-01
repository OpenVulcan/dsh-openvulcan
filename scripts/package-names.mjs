import assert from 'node:assert/strict'
import root from '../package.json' with { type: 'json' }
import manifest from '../packages/openvulcan/package.json' with { type: 'json' }

// DSH Plugin indexes the root manifest. Keep it aligned with the packaged plugin.
// DSH Plugin 从根清单识别插件，构建和发布前核对实际打包的名称与版本。
assert.equal(root.name, manifest.name, 'Root package name must match the DSH plugin')
assert.equal(root.version, manifest.version, 'Root package version must match the DSH plugin')

// DSH persists both the entry ID and the loader name in its user overrides.
// DSH 的用户补丁同时校验条目 ID 和加载名，不能随 npm 安装名更改。
export const primaryName = manifest.name
export const runtimeName = '@openvulcan/' + primaryName
assert.notEqual(root.private, true, 'The repository root must be an installable DSH bundle')
assert.equal(root.engines.dsh, manifest.engines.dsh)
assert.equal(new URL(root.dsh.bundle.patch, new URL('../', import.meta.url)).href,
  new URL(manifest.dsh.bundle.patch, new URL('../packages/openvulcan/', import.meta.url)).href)
// Test archives embed their own runtime and need no corresponding npm release.
// 本地测试包内置运行模块，无需先发布同版本的 npm 包。
if (!root.version.includes('-')) {
  assert.equal(root.dependencies[runtimeName], root.version, 'Pin the GitHub bundle to the same runtime release')
}
export const archive = ({ name, version }) => name.replace(/^@/, '').replace('/', '-') + '-' + version + '.tgz'
