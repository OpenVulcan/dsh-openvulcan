export const endpoint = '/api/openvulcan/skills'
export const resources = ['skills', 'node', 'pnpm', 'npm', 'uv', 'python', 'pypi'] as const
export type Resource = typeof resources[number]
export type Origin = 'npm' | 'mirror'
export type DownloadSettings = { preset: 'host' | Origin; overrides: Partial<Record<Resource, Origin>>; automatic: boolean }
export type Speeds = Record<Resource, Record<Origin, number | null>>
export type Mode = 'default' | 'explicit' | 'implicit'
export type GuideMode = 'default' | 'auto' | 'always' | 'manual'
export interface Skill {
  prompt?: { origin: 'plugin' | 'system' | 'user'; external?: boolean; manual?: boolean; removable?: boolean; detached?: boolean }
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
    id: string; name: string; description: string; runtime: string; host?: string
    mode: Mode; effective: Exclude<Mode, 'default'>
  }[]
}
export interface OfficialSkill {
  host?: string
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
  settings: DownloadSettings
  resolved?: Origin
  speeds?: Speeds
  official: OfficialSkill[]
  legacy: boolean
  standalone?: string
  writable: boolean
  skills: Skill[]
}
