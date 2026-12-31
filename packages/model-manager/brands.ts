import type { AccountDirectory, AccountRow } from '../accounts/contracts.ts'
import { codexId, platformId, supplementOwners, unboundAccount } from '../accounts/contracts.ts'
import { inLibrary, type Profile } from '../harness/providers.ts'
import type { Group } from '../harness/directory.ts'
import { planId } from '../provider-chatgpt/contracts.ts'

// Brand, protocol and credential identity are independent. Only group known IDs.
// 仅按明确的供应商 ID 分组，品牌不会改写协议或账号路由。
const families = [
  { id: 'open-design', name: 'OpenDesign', entries: ['open-design', 'open-design-account'] },
  { id: 'stepfun', name: 'StepFun', entries: ['stepfun-plan-cn', 'stepfun-plan-global', 'stepfun-cn', 'stepfun-global'] },
  { id: 'openai', name: 'OpenAI', entries: [planId, 'openai', codexId] },
  { id: 'deepseek', name: 'DeepSeek', entries: ['deepseek-account', 'deepseek-official', 'deepseek'] },
  { id: 'google', name: 'Google', entries: ['google', 'google-vertex', 'google-ai-ultra'] },
  { id: 'cloudflare', name: 'Cloudflare', entries: ['cloudflare-ai-gateway', 'cloudflare-workers-ai'] },
  { id: 'minimax', name: 'MiniMax', entries: ['minimax', 'minimax-cn'] },
  { id: 'moonshotai', name: 'Moonshot AI', entries: ['moonshotai', 'moonshotai-cn', 'kimi-coding'] },
  { id: 'opencode', name: 'OpenCode', entries: ['opencode', 'opencode-go'] },
  { id: 'qwen-token-plan', name: 'Qwen', entries: ['qwen-token-plan', 'qwen-token-plan-cn',
    'qwen-token-plan-individual', 'qwen-token-plan-individual-cn', 'modelstudio'] },
  { id: 'xiaomi', name: 'Xiaomi', entries: ['xiaomi', 'xiaomi-token-plan-ams', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-sgp'] },
  { id: 'zai', name: 'Z.AI', entries: ['zai', 'zai-coding-cn'] },
]

export function brand(id: string, name: string) {
  const owner = supplementOwners.get(id) ?? id
  return families.find(item => item.entries.includes(owner)) ?? { id, name, entries: [id] }
}

// Menu scope always comes from the full directory, even while the sidebar is filtered.
// 添加入口取完整目录，侧栏搜索不影响已配置判断。
export function availableEntries(profiles: Map<string, Profile>, info: AccountDirectory | undefined,
  configured: Brand[], chatLabel: string) {
  const used = new Map(configured.map(item => [item.id, new Set(item.services.map(s => s.id))]))
  const choices = new Map<string, { id: string; name: string; family: ReturnType<typeof brand>; existing: boolean }>()
  function include(id: string, name: string) {
    const family = brand(id, name)
    const active = used.get(family.id)
    if (!active?.has(id)) choices.set(id, { id, name, family, existing: !!active })
  }
  for (const [id, profile] of profiles) {
    if (id !== platformId) include(id, info?.sources.find(s => s.id === id)?.name ?? profile.route.displayName)
  }
  for (const source of info?.sources ?? []) {
    if (source.managed || source.id === platformId) include(source.id, source.name)
  }
  include(planId, chatLabel)
  return [...choices.values()].sort((a, b) => Number(b.family.id === 'openai') - Number(a.family.id === 'openai') ||
    a.family.name.localeCompare(b.family.name) || a.family.entries.indexOf(a.id) - b.family.entries.indexOf(b.id))
}

export interface Service {
  id: string
  name: string
  routes: { group: Group; label?: string }[]
}
export interface Brand {
  id: string
  name: string
  services: Service[]
}

export function configuredGroups(groups: Group[], profiles: Map<string, Profile>, hasPlan: boolean) {
  const result = new Map(groups.map(group => [group.id, group]))
  if (!hasPlan) result.delete(planId)
  for (const [id, row] of profiles) {
    // A built-in catalog and an empty account adapter do not constitute user configuration.
    // 内置目录和未登录的账号适配器都不能作为已配置的依据。
    if (id === platformId) {
      if (!result.get(id)?.models.length) result.delete(id)
    } else if (!inLibrary(row)) result.delete(id)
    else if (!result.has(id)) result.set(id, { id, name: row.route.displayName, models: [] })
  }
  // Keep the real model route, but count each original account once. Explicit host profiles win.
  // 保留模型实际路由，只统计一次原账号。宿主显式配置的独立入口优先。
  for (const [id, owner] of supplementOwners) {
    if (profiles.has(id)) continue
    const supplement = result.get(id)
    result.delete(id)
    const original = result.get(owner)
    if (original && supplement?.models.length) {
      const native = new Set(original.models.map(m => m.id))
      const missing = supplement.models.filter(m => !native.has(m.id)).map(m => ({ ...m, routeProvider: supplement.id }))
      result.set(owner, { ...original, models: [...original.models, ...missing] })
    }
  }
  return [...result.values()]
}

// Search and temporary disconnections must not shift the other providers' saved slots.
// 搜索和临时断开连接都保留其余供应商的排序位置。
export function providerRail(all: Brand[], visible: Brand[], saved: readonly string[] = []) {
  const order = [...new Set([...saved, ...all.map(b => b.id)])]
  const byId = new Map(visible.map(b => [b.id, b]))
  const brands = order.flatMap(id => byId.get(id) ?? [])
  return { order, brands }
}

export function moveProvider(order: string[], visible: Brand[], from: string, to: string, after: boolean) {
  const ids = visible.map(b => b.id)
  const source = ids.indexOf(from)
  const target = ids.indexOf(to)
  if (source < 0 || target < 0 || source === target) return
  const insertion = target + Number(after) - Number(source < target)
  if (insertion === source) return
  ids.splice(source, 1)
  ids.splice(insertion, 0, from)
  const moved = new Set(ids)
  let index = 0
  return order.map(id => moved.has(id) ? ids[index++]! : id)
}

export function brandsFor(groups: Group[], directory: AccountDirectory | undefined, query: string, label?: (service: Service) => string) {
  const sources = new Map(directory?.sources.map(s => [s.id, s]))
  const routes = new Map(groups.map(g => [g.id, g]))
  const extras = new Map(directory?.accounts.map(a => [a.id, a]))
  const suppliers = new Map<string, Brand>()
  const byService = new Map<string, AccountRow[]>()
  for (const account of extras.values()) {
    const rows = byService.get(account.provider) ?? []
    rows.push(account)
    byService.set(account.provider, rows)
  }
  const needle = query.trim().toLowerCase()
  const matches = (...values: string[]) => values.some(v => v.toLowerCase().includes(needle))
  for (const id of new Set([...routes.keys(), ...byService.keys()])) {
    if (extras.has(id) || unboundAccount(id, directory)) continue
    const name = sources.get(id)?.name ?? routes.get(id)?.name ?? id
    const family = brand(id, name)
    const service: Service = { id, name, routes: [] }
    const all = matches(family.name, id, name, label?.(service) ?? '')
    const candidates = [...(routes.has(id) ? [{ id, label: sources.get(id)?.originalLabel }] : []),
      ...(byService.get(id) ?? []).map(row => ({ id: row.id, label: row.unnamed ? undefined : row.label }))]
    for (const account of candidates) {
      const route = extras.get(account.id)?.blocked ? undefined : routes.get(account.id)
      const group = route ?? { id: account.id, name, models: [] }
      const include = all || (account.label && matches(account.label))
      const models = include ? group.models : group.models.filter(m => !m.serviceHidden && matches(m.name, m.id, m.key))
      if (include || models.length) service.routes.push({ group: { ...group, models }, label: account.label })
    }
    if (!service.routes.length) continue
    const item = suppliers.get(family.id) ?? { id: family.id, name: family.name, services: [] as Service[] }
    item.services.push(service)
    item.services.sort((a, b) => family.entries.indexOf(a.id) - family.entries.indexOf(b.id))
    suppliers.set(item.id, item)
  }
  const priority = (item: Brand) => item.id === 'openai' ? 0 : item.services.some(s => s.routes.some(r => r.group.models.length)) ? 1 : 2
  return [...suppliers.values()].sort((a, b) => priority(a) - priority(b) || a.name.localeCompare(b.name))
}
