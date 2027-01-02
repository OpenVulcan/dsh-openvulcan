import type { ProjectMemory } from './service.ts'

type HostGuide = { id: string; name: string; description: string; version: string; direct?: true }

export function hostGuides(memory: ProjectMemory): HostGuide[] {
  return memory.ctx?.get?.('openvulcanAssistantSkills')?.list() ?? []
}

export function currentGuide(memory: ProjectMemory, row: Pick<HostGuide, 'id' | 'version'>) {
  return hostGuides(memory).some(item => item.id === row.id && item.version === row.version)
}

// A one-turn pack resolves names within the current grant set only.
// 同名指引需要按 ID 单独查询，避免跨项目选错来源。
const packs: Record<string, string[]> = {
  support: ['manual', 'diagnostics', 'models', 'skills'],
  delivery: ['bots', 'goal', 'verification'],
  development: ['sharpen-ask', 'blast-radius', 'bug-fix-goal', 'test-first', 'prove-it-works'],
  office: ['office'], media: ['media'], research: ['research'], operations: ['operations'],
}
export function guidePack(id: string) {
  return Object.keys(packs).find(pack => packs[pack].some(name => id === 'prompt:openvulcan-' + name))
}
export const guidanceBudget = 2400
export function turnPins(rows: {id: string; name: string}[], pinned: string[], text?: string) {
  const pack = /^\/pack\s+([a-z]+(?:\+[a-z]+)*)(?:\s|$)/i.exec(text?.trim() ?? '')?.[1]
  if (pack) {
    const selected = new Set(pack.toLowerCase().split('+'))
    return new Set(rows.filter(r => selected.has(guidePack(r.id) ?? '')).map(r => r.id))
  }
  const names = /^\/use\s+([a-z0-9-]+(?:\+[a-z0-9-]+)*)(?:\s|$)/i.exec(text?.trim() ?? '')?.[1]
  if (!names) return new Set(pinned)
  const ids = new Set<string>()
  for (const name of names.split('+')) {
    const matches = rows.filter(r => r.name === name || r.name === 'ovbot-learned-' + name)
    if (matches.length === 1) ids.add(matches[0].id)
  }
  return ids
}
