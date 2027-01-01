import { reviewTools, type ExecutionProfile as Role } from './contracts.ts'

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

export function permitted(role: Role, name: string) {
  if (role.review) return reviewTools.includes(name) && (!role.tools.length || role.tools.includes(name))
  if (role.calls && (name === extensionCall || name === skillCall))
    return role.calls.some(id => callName(id) === name)
  if (name === resultReader && role.calls?.some(id => callName(id) === skillCall)) return true
  if (name === 'skill' && (role.calls?.length || role.skills.length)) return true
  return !role.tools.length || role.tools.includes(name)
}

export const restricted = (role: Role) => role.review || role.tools.length > 0 || role.calls !== undefined
export function filterTools(policy: Role, available: string[], calls: CallOption[]) {
  const live = new Set(calls.filter(row => allowsCall(policy, row.id)).map(row => callName(row.id)))
  return available.filter(name => permitted(policy, name) &&
    (name !== extensionCall && name !== skillCall || live.has(name)))
}
