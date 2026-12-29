import { SkillError } from 'vulcanskills/core'

const maxActions = 20
const identifier = { type: 'string', minLength: 1 }
export const discovery = {
  description: 'Discover and run implicit VulcanSkills actions. Use list alone to refresh. Use describe with skill and exactly one of action, actions (batch), or group (prefix before the first underscore). Use call with skill, one action and arguments to execute.',
  parameters: {
    type: 'object', additionalProperties: false,
    properties: {
      operation: { type: 'string', enum: ['list', 'describe', 'call'] },
      skill: { ...identifier, description: 'Required for describe and call. Use the exact skill name from the guide.' },
      action: { ...identifier, description: 'Exact action ID. For a whole family use describe with group instead of a wildcard.' },
      arguments: { type: 'object' },
      actions: { type: 'array', items: identifier, minItems: 1, maxItems: maxActions, uniqueItems: true },
      group: { type: 'string', pattern: '^[^_]+$' },
    },
  },
}

export function validateOperation(args) {
  const operation = args.operation === undefined ? 'call' : args.operation
  const keys = Object.keys(args).filter(key => key !== 'operation')
  const id = value => typeof value === 'string' && value.trim().length > 0
  if (operation === 'list' && !keys.length) return operation
  if (operation === 'describe' || operation === 'call') {
    if (!id(args.skill)) {
      throw new SkillError('invalid_arguments', `Missing "skill" for ${operation}. Include the exact skill name from the guide.`)
    }
    if (operation === 'describe' && keys.length === 2 && (
      id(args.action) || (id(args.group) && !args.group.includes('_')) ||
      (Array.isArray(args.actions) && args.actions.length && args.actions.length <= maxActions &&
       args.actions.every(id) && new Set(args.actions).size === args.actions.length)
    )) return operation
    if (operation === 'describe') {
      throw new SkillError('invalid_arguments', `Use "skill" with exactly one of "action", "actions" (1–${maxActions} unique IDs), or "group" for describe.`)
    }
    if (keys.length === 3 && id(args.action) && args.arguments &&
        typeof args.arguments === 'object' && !Array.isArray(args.arguments)) return operation
    throw new SkillError('invalid_arguments', 'Use "skill", one "action" and an "arguments" object for call.')
  }
  throw new SkillError('invalid_arguments', discovery.description)
}

// All schema selection uses the same already-scoped map as execution.
// 查询仅从当前作用域内可执行的隐式动作中选择，指定的动作缺少任何一项就拒绝整批。
export function describeActions(skill, args, visible) {
  const ids = args.group ? [...visible.keys()].filter(id => id.startsWith(args.group + '_'))
    : args.actions ?? [args.action]
  if (!ids.length || !ids.every(id => visible.has(id))) {
    if (ids.some(id => id.includes('*'))) {
      throw new SkillError('invalid_arguments', 'Use exact action IDs. For a family, use describe with "group" set to the prefix before the first underscore.')
    }
    throw new SkillError('tool_not_found', 'Implicit action is not available in this session.')
  }
  const actions = ids.map(action => {
    const { description, parameters } = visible.get(action)
    return { action, description, parameters }
  })
  return args.action ? { skill, ...actions[0] } : { skill, actions }
}
