import { reviewTools, type Surface, type ExecutionProfile as Role } from './contracts.ts'

export const extensionCall = 'vulcan_tools_call'
export const skillCall = 'vulcan_skills_call'
export const resultReader = 'vulcan_skills_read'
export const bridge = (name: string) => [extensionCall, skillCall, resultReader, 'skill'].includes(name)
export const actionKey = (skill: string, action: string) => 'skill/' + skill + '/' + action
export const callName = (key: string) => key.startsWith('skill/') ? skillCall : extensionCall
export type CallOption = { id: string; name: string; skill?: string; target?: string }
export type Options = { tools: string[]; calls: CallOption[]; skills: string[] }

// An omitted list inherits the host. An explicit empty call list blocks both dispatchers.
// 未配置时跟随宿主，明确清空扩展清单时关闭两个分发入口。
export function allowsCall(policy: Role | undefined, key: string) {
  if (!policy) return true
  if (policy.review) return false
  return policy.calls ? policy.calls.includes(key) : !policy.tools.length || policy.tools.includes(callName(key))
}

// The registered MCP server identity is part of the DSH tool name. Never
// interpret an arbitrary executable or a model-provided URL as a local agent.
export function toolSurface(name: string): Surface | undefined {
  if (['cua', 'cua_run_code'].includes(name) || /^mcp__(?:cua|computer-use)__/.test(name)) return 'desktopControl'
  if (/^(?:browser_|mcp__(?:playwright|chrome-devtools|browser(?:-[a-zA-Z0-9_-]+)?|puppeteer)__)/.test(name)) return 'browserControl'
  if (/^mcp__(?:cli-[a-zA-Z0-9_-]+|codex|claude-code|opencode|gemini-cli)__/.test(name)) return 'localAgent'
}

export function surfaceRequest(text: string) {
  const match = /^\/(cli|browser|computer)\s+([\s\S]+)$/i.exec(text.trim())
  if (!match) return
  const family: Surface = match[1]!.toLowerCase() === 'cli' ? 'localAgent'
    : match[1]!.toLowerCase() === 'browser' ? 'browserControl' : 'desktopControl'
  if (family === 'browserControl' && match[2]!.startsWith('@')) {
    const id = /^@([a-zA-Z0-9-]{1,32})\s+\S/.exec(match[2]!)?.[1]
    if (!id) throw Error('invalid_input')
    return { family, server: 'browser-' + id }
  }
  if (family !== 'localAgent') return { family }
  const agent = /^([a-zA-Z0-9_-]{1,32})\s+[\s\S]+$/.exec(match[2]!)?.[1]
  if (!agent || agent.includes('__') || toolSurface('mcp__' + agent + '__run') !== family) throw Error('invalid_input')
  return { family, server: agent }
}

export function inSurface(name: string, target: NonNullable<ReturnType<typeof surfaceRequest>>) {
  if (!target.server && name.startsWith('mcp__browser-')) return false
  return toolSurface(name) === target.family && (!target.server || name.startsWith('mcp__' + target.server + '__'))
}

// Build groups from registered call IDs. Never persist a wildcard that could grant future tools.
// 按已注册的操作分组，只保存当前具体 ID，不授权将来新增的工具。
export function callGroups(ids: readonly string[]) {
  const groups = new Map<string, Set<string>>()
  for (const id of ids) {
    const key = /^skill\/([^/]+)\//.exec(id)?.[1]
    const name = key ? 'skill/' + key : id.startsWith('media_run/') || id === 'media_list' ? 'media'
      : ['search', 'fetch', 'web_search', 'web_fetch'].includes(id) ? 'web' : undefined
    if (!name) continue
    if (!groups.has(name)) groups.set(name, new Set())
    groups.get(name)!.add(id)
  }
  return Array.from(groups, ([id, keys]) => ({ id, keys: [...keys] }))
}

export function permitted(role: Role, name: string) {
  const family = toolSurface(name)
  if (family && role.blocked?.includes(family)) return false
  if (role.review) return reviewTools.includes(name) && (!role.tools.length || role.tools.includes(name))
  if (role.calls && (name === extensionCall || name === skillCall))
    return role.calls.some(id => callName(id) === name)
  if (name === resultReader && role.calls?.some(id => callName(id) === skillCall)) return true
  if (name === 'skill' && (role.calls?.length || role.skills.length)) return true
  return !role.tools.length || role.tools.includes(name)
}

export const restricted = (role: Role) => role.review || !!role.blocked?.length || role.tools.length > 0 || role.calls !== undefined
export function filterTools(policy: Role, available: string[], calls: CallOption[]) {
  const live = new Set(calls.filter(row => allowsCall(policy, row.id)).map(row => callName(row.id)))
  return available.filter(name => permitted(policy, name) &&
    (name !== extensionCall && name !== skillCall || live.has(name)))
}

// Desktop input and browser automation can target the same foreground window.
// 浏览器与桌面可能在同一个前台窗口操作，按宿主回合互斥，不覆盖用户操作。
export function surfaceLease<T extends object>() {
  let owner: T | undefined
  return {
    acquire(session: T, name: string) {
      const surface = toolSurface(name)
      if (surface !== 'desktopControl' && surface !== 'browserControl') return
      if (owner && owner !== session) return 'Another Bot is controlling the desktop. Wait for it to finish or ask the user to stop it.'
      owner = session
    },
    release(session: T) { if (session === owner) owner = undefined }
  }
}
