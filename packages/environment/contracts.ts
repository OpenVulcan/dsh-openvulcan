export const endpoint = '/api/openvulcan/environment'
export const limits = { name: 128, description: 500, value: 16384, batch: 12, reason: 1000 }
export type Scope = 'global' | 'workspace' | 'session'
export interface Target { scope: Scope; target: string }
export interface Variable extends Target {
  name: string
  description: string
  secret: boolean
  inject?: boolean
  value?: string
  mcp?: string
  shell?: string
}
export interface Directory {
  protection: Protection
  revision: string
  variables: Variable[]
  workspaces: { id: string; title: string; sessions: string[] }[]
}
export interface Protection { streaming: boolean; spill: string[] }
export interface Prompt {
  id: string
  session: string
  workspace?: string
  reason: string
  fields: { name: string; description: string }[]
}
export function same(a: Target, b: Target) {
  return a.scope === b.scope && a.target === b.target
}
export const prefix = 'DSH_OV_'
// Keep RC1's shell facts and its runtime controls out of user-defined variables.
// 保留 RC1 的运行时变量和 shell 内置字段，名称按大小写不敏感比较。
const reserved = new Set([
  'DSH_HOME', 'DSH_SHELL', 'DSH_SESSION_ID', 'DSH_PROFILE', 'DSH_PROFILE_DIR', 'DSH_INSTALL_DIR', 'DSH_NODE_EXECUTABLE',
  'DSH_PTY_SESSION_ID', 'DSH_PERMISSION_MODE', 'DSH_PTC_RUNTIME_NODE', 'DSH_AGENTS_HOME', 'DSH_BUNDLED_SKILL_DIR',
  'DSH_SNAPSHOT', 'DSH_SPEECH_TOKEN', 'DSH_SUBPROCESS_CONTROL', 'DSH_SUBPROCESS_RUNNER',
  'DSH_TELEMETRY_DISABLED', 'DSH_TELEMETRY_MODE', 'DSH_SESSION_LOG_ALLOW_CUSTOM_ENDPOINTS',
  'DSH_USER_AGENT_SUFFIX', 'DSH_WEB_FETCH_PROVIDER', 'DSH_WEB_SEARCH_PROVIDER', 'DSH_WEB_URL',
  'DSH_CUA_CONSENT', 'DSH_CUA_WORKSPACE', 'DSH_DIALOG_TITLE', 'DSH_CLIENT_BUILD_PROFILE',
  'DSH_CLIENT_VERSION', 'DSH_CLIENT_TITLE', 'DSH_CLIENT_GIT_DIRTY', 'DSH_CLIENT_COMMIT_HASH',
])
export const reservedName = (name: string) => reserved.has(name.toUpperCase()) || Object.hasOwn(Object.prototype, name)
export const namePattern = '(?:(?![dD][sS][hH]_)|[dD][sS][hH]_(?![oO][vV]_)|[dD][sS][hH]_[oO][vV]_)[a-zA-Z_][a-zA-Z0-9_]*'
export const managedName = (name: string) => name.toUpperCase().startsWith('DSH_')
export function alias(name: string) {
  const upper = name.toUpperCase()
  return (upper.startsWith(prefix) ? upper : prefix + upper) as `DSH_${string}`
}
