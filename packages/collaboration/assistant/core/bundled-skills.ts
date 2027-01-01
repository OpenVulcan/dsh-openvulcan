import type { ProjectMemory } from './service.ts'

type HostGuide = { id: string; name: string; description: string; version: string; direct?: true }

export function hostGuides(memory: ProjectMemory): HostGuide[] {
  return memory.ctx?.get?.('openvulcanAssistantSkills')?.list() ?? []
}

export function currentGuide(memory: ProjectMemory, row: Pick<HostGuide, 'id' | 'version'>) {
  return hostGuides(memory).some(item => item.id === row.id && item.version === row.version)
}
