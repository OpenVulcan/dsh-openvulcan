import type { AccountDirectory, AccountRow } from '../accounts/contracts.ts'
import { codexId } from '../accounts/contracts.ts'
import type { Group } from '../harness/directory.ts'
import { planId } from '../provider-chatgpt/contracts.ts'

// Brand, protocol and credential identity are independent. Only group known IDs.
// 仅按明确的供应商 ID 分组，品牌不会改写协议或账号路由。
const families = [
  { id: 'openai', name: 'OpenAI', entries: [planId, 'openai', codexId] },
  { id: 'deepseek', name: 'DeepSeek', entries: ['deepseek-account', 'deepseek-official', 'deepseek'] },
  { id: 'google', name: 'Google', entries: ['google', 'google-vertex'] },
  { id: 'minimax', name: 'MiniMax', entries: ['minimax', 'minimax-cn'] },
  { id: 'moonshotai', name: 'Moonshot AI', entries: ['moonshotai', 'moonshotai-cn', 'kimi-coding'] },
  { id: 'opencode', name: 'OpenCode', entries: ['opencode', 'opencode-go'] },
  { id: 'qwen-token-plan', name: 'Qwen', entries: ['qwen-token-plan', 'qwen-token-plan-cn',
    'qwen-token-plan-individual', 'qwen-token-plan-individual-cn'] },
  { id: 'xiaomi', name: 'Xiaomi', entries: ['xiaomi', 'xiaomi-token-plan-ams', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-sgp'] },
  { id: 'zai', name: 'Z.AI', entries: ['zai', 'zai-coding-cn'] },
]

export function brand(id: string, name: string) {
  return families.find(item => item.entries.includes(id)) ?? { id, name, entries: [id] }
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

export function brandsFor(groups: Group[], directory: AccountDirectory | undefined, query: string, label?: (service: Service) => string) {
  const sources = new Map(directory?.sources.map(s => [s.id, s]))
  const routes = new Map(groups.map(g => [g.id, g]))
  const extras = new Map(directory?.accounts.map(a => [a.id, a]))
  const suppliers = new Map<string, Brand>()
  const byService = new Map<string, AccountRow[]>()
  for (const account of extras.values()) {
    if (account.blocked) continue
    const rows = byService.get(account.provider) ?? []
    rows.push(account)
    byService.set(account.provider, rows)
  }
  const needle = query.trim().toLowerCase()
  const matches = (...values: string[]) => values.some(v => v.toLowerCase().includes(needle))
  // Unconfigured services stay discoverable without enumerating their models.
  // 未配置的服务保留设置入口，不伪造已授权模型。
  for (const id of new Set([...routes.keys(), ...sources.keys()])) {
    if (extras.has(id)) continue
    const name = sources.get(id)?.name ?? routes.get(id)?.name ?? id
    const family = brand(id, name)
    const service: Service = { id, name, routes: [] }
    const all = matches(family.name, id, name, label?.(service) ?? '')
    const candidates = [{ id, label: undefined }, ...(byService.get(id) ?? [])]
    for (const account of candidates) {
      const group = routes.get(account.id) ?? { id: account.id, name, models: [] }
      const include = all || (account.label && matches(account.label))
      const models = include ? group.models : group.models.filter(m => matches(m.name, m.id, m.key))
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
