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
export const archive = ({ name, version }) => name.replace(/^@/, '').replace('/', '-') + '-' + version + '.tgz'
