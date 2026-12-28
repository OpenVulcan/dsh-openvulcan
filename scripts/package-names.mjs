import manifest from '../packages/openvulcan/package.json' with { type: 'json' }

// DSH persists both the entry ID and the loader name in its user overrides.
// DSH 的用户补丁同时校验条目 ID 和加载名，不能随 npm 安装名更改。
export const primaryName = manifest.name
export const runtimeName = '@openvulcan/' + primaryName
export const archive = ({ name, version }) => name.replace(/^@/, '').replace('/', '-') + '-' + version + '.tgz'
