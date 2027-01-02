import type { Catalog, OfficialSkill, Skill } from './contracts.ts'

export const states = ['allStates', 'uninstalled', 'installed', 'disabled', 'enabled'] as const
export type Status = typeof states[number]
export type Origin = 'origins' | 'local' | 'npm' | 'official' | 'system' | 'user' | 'plugin'

export interface Row {
  id: string
  name: string
  skill?: Skill
  item?: OfficialSkill
  origin: Exclude<Origin, 'origins'>
}

// Installation and enablement are separate dimensions. An official skill only has one row.
// 安装和启用是两个维度。同一官方技能只保留一行。
export function library(data: Catalog): Row[] {
  const installed = new Map(data.skills.map(skill => [skill.id, skill]))
  const rows: Row[] = data.official.map(item => {
    const skill = installed.get(item.id)
    installed.delete(item.id)
    return { id: item.id, name: item.name, origin: 'official', skill, item }
  })
  for (const skill of installed.values()) {
    const origin = skill.official ? 'official' : skill.source.startsWith('npm:') ? 'npm' : 'local'
    rows.push({ id: skill.id, name: skill.name, origin: skill.prompt?.origin ?? origin, skill })
  }
  return rows
}

export function canPrepare(skill: Pick<Skill, 'enabled' | 'official' | 'tools'>) {
  return skill.enabled && !skill.official &&
    skill.tools.some(tool => !tool.host && (tool.runtime === 'node' || tool.runtime === 'python'))
}

export function hasStatus({ skill }: Row, status: Status) {
  switch (status) {
    case 'allStates': return true
    case 'installed': return !!skill
    case 'uninstalled': return !skill
    case 'enabled': return skill?.enabled === true
    case 'disabled': return skill?.enabled === false
  }
}
