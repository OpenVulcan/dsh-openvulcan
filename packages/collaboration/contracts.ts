export const featureId = 'openvulcan-collaboration'
export const endpoint = '/api/openvulcan/collaboration'
export const limits = {
  brief: 8000,
  result: 4000,
  title: 128,
  jobs: 1000,
  roles: 64,
  parallel: 4,
  references: 16,
  tools: 100,
  calls: 512,
  steps: 200,
  tokens: 50_000_000,
  cost: 1000,
  notes: 256,
  repos: 12,
  pollMs: 15 * 60_000,
}
export type Route = { provider: string; model: string; reasoningEffort?: string }
export const surfaces = ['localAgent', 'browserControl', 'desktopControl'] as const
export type Surface = typeof surfaces[number]
export type Role = {
  id: string
  name: string
  instruction: string
  route?: Route
  allowPool?: true
  review: boolean
  tools: string[]
  blocked?: Surface[]
  calls?: string[]
  skills: string[]
  parallel: number
  steps: number
  tokens: number
  cost: number
}
export const emptyRole: Role = {
  id: '',
  name: '',
  instruction: '',
  review: false,
  tools: [],
  skills: [],
  parallel: 1,
  steps: 30,
  tokens: 0,
  cost: 0,
}
export const phases = [
  'draft',
  'waiting',
  'starting',
  'running',
  'stopping',
  'review',
  'failed',
  'uncertain',
  'done',
  'cancelled',
] as const
export type Phase = (typeof phases)[number]
export type Tree = { path: string; branch: string; base: string; rootBranch: string }
export type Meter = { requests: number; total: number; cost: number; unknown: number }
export interface Job {
  id: string
  title: string
  brief: string
  workspace: string
  root: string
  created: number
  updated: number
  status: Phase
  roleId?: string
  policy?: Role
  parent?: string
  resumeAfter?: number
  room?: string
  goal?: string
  report?: string
  depends: string[]
  owner?: string
  isolated: boolean
  tree?: Tree
  combine?: string[]
  heads?: string[]
  acceptedHead?: string
  merged?: string
  link?: boolean
  session?: string
  message?: string
  start?: number
  end?: number
  result?: string
  issue?: string
  acknowledged?: boolean
  steps?: number
  meter?: Meter
  due?: number
  archived?: boolean
  source?: string
  key?: string
  route?: Route
  executedRoute?: Route
  actions?: string[]
  revision: number
}
export interface Note {
  id: string
  job?: string
  workspace: string
  root: string
  title: string
  body: string
  skill: boolean
  active: boolean
}
export type ExecutionProfile = Omit<Role, 'id' | 'name' | 'instruction' | 'route'>
export type BotDirectory = {
  ceiling?: Pick<Route, 'provider' | 'model'>[]
  bots: { id: string; privateBot?: boolean; name: string; instruction: string; route?: Route; targets: { id: string; root: string }[] }[]
  groups: { id: string; name: string; goal: string; members: string[] }[]
}
export const botRole = (id: string) => 'bot:' + id
export const isBotRole = (id?: string) => !!id?.startsWith('bot:')
export interface Board {
  profiles?: Record<string, ExecutionProfile>
  // Ephemeral. Names, model selections and grants always belong to the live Bots directory.
  // 名称、模型和授权始终读取 Bots 目录，不在编排库中保存副本。
  directory?: BotDirectory
  team?: import('./team-types.ts').TeamData
  jobs: Job[]
  roles: Role[]
  notes: Note[]
  repos: { repo: string; workspace: string; root: string }[]
  checked?: number
  githubError?: boolean
  learning: boolean
  coordinators: { id: string; workspace: string; root: string }[]
}
export function withinCeiling(state: Board, route?: Route) {
  const ceiling = state.directory?.ceiling
  return !ceiling || !!route && ceiling.some(m => m.provider === route.provider && m.model === route.model)
}

export function canAssign(state: Board, id: string | undefined, workspace: string, root: string) {
  if (!isBotRole(id)) return true
  const bot = state.directory?.bots.find(b => botRole(b.id) === id)
  return !!bot?.route && !bot.privateBot && withinCeiling(state, bot.route) && bot.targets.some(t => t.id === workspace && t.root === root)
}

export function roster(directory: BotDirectory | undefined, crewId: string) {
  const group = directory?.groups.find(g => g.id === crewId)
  if (group) return group.members.map(botRole)
  if (directory?.bots.some(b => b.id === crewId && !b.privateBot)) return [botRole(crewId)]
  return []
}

export function canRunRoom(state: Board, room: Pick<import('./team-types.ts').Room, 'crewId' | 'targets' | 'members' | 'workers' | 'pool'>) {
  const participants = [...room.members, ...room.workers, ...room.pool]
  if (!room.crewId) return !participants.some(isBotRole)
  const members = roster(state.directory, room.crewId)
  return !!members.length && members.length === room.members.length &&
    members.every(id => room.members.includes(id)) && participants.every(id => members.includes(id)) &&
    members.every(id => room.targets.every(t => canAssign(state, id, t.id, t.root)))
}

export type Workspace = { id: string; title: string; root: string; sessions: string[] }
export type View = Omit<Board, 'team'> & {
  bots?: import('./team-types.ts').TeamView
  spaces: Workspace[]
  memoryInstalled?: boolean
  worktrees: boolean
  pricing: boolean
  version: string
  tools: string[]
}
export type Quote = { input: number; output: number; stale: boolean }
export interface Preview {
  head: string
  summary: string
  patch: string
  canMerge: boolean
  reason?: string
}
export const working = (s: Phase) => s === 'starting' || s === 'running' || s === 'stopping'
export const attention = (job: Job) =>
  !job.archived &&
  (['failed', 'review', 'uncertain', 'draft'].includes(job.status) || (!!job.due && job.due <= Date.now()))
export const toolName = 'openvulcan_tasks'
export const reviewTools = ['read', 'glob', 'grep', 'read_image', 'web_search', 'web_fetch']
