export const endpoint = '/api/openvulcan/skills'
export type Mode = 'default' | 'explicit' | 'implicit'
export type GuideMode = 'default' | 'auto' | 'always' | 'manual'
export interface Skill {
  id: string
  version: string
  name: string
  description: string
  enabled: boolean
  icon?: string
  official: boolean
  source: string
  error?: string
  guide?: string
  registration?: {
    mode: GuideMode
    packageMode: Exclude<GuideMode, 'default'>
    modelInvocable: boolean
    required: boolean
  }
  tools: {
    id: string; name: string; description: string; runtime: string
    mode: Mode; effective: Exclude<Mode, 'default'>
  }[]
}
export interface OfficialSkill {
  id: string
  name: string
  target: string
  supported: boolean
  error?: string
  version?: string
  offline: boolean
  installed?: string
  legacy?: string
  update: boolean
}
export interface Catalog {
  official: OfficialSkill[]
  legacy: boolean
  standalone?: string
  writable: boolean
  skills: Skill[]
}
