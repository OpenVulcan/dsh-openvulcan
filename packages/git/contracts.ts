export const gitPath = '/api/openvulcan/git'
export const feature = 'openvulcan-git'
export const official = '@deepseek-ai/dsh-experimental-forge-bundle'
export type Phase = 'waiting' | 'loading' | 'active' | 'restart' | 'conflict' | 'unsupported' | 'error'
export type Change = { path: string; old?: string; index: string; work: string }
export type Status = Update & {
  root: string
  branch: string
  head: string
  upstream?: string
  ahead: number
  behind: number
  changes: Change[]
  repositories: string[]
  previewUnchanged?: boolean
  model?: string
  version: string
}
export type GitRef = { kind: 'local' | 'remote' | 'tag'; name: string }
export type History = {
  id: string
  subject: string
  body: string
  author: string
  email: string
  date: string
  parents: string[]
  refs: GitRef[]
}
export type HistoryPage = { commits: History[]; next?: string }
export type Action =
  | 'repositories'
  | 'wait'
  | 'summary'
  | 'preferences'
  | 'status'
  | 'history'
  | 'branches'
  | 'diff'
  | 'stage'
  | 'unstage'
  | 'commit'
  | 'pull'
  | 'push'
  | 'switch'
  | 'create'
  | 'preview'
  | 'generate'
export interface Query {
  action: Action
  sessionId: string
  repo: number
  version?: string
  path?: string
  index?: boolean
  text?: string
  digest?: string
  preferences?: SyncOptions
  since?: Revision
  force?: boolean
  resume?: boolean
  offset?: number
  headOnly?: boolean
}
export interface Preview {
  patch: string
  digest: string
  model: string
  truncated: boolean
}
export const pageSize = 60
export const commitLimit = 8192
export const previewLimit = 24000

export interface SyncOptions {
  refreshSeconds: number
  autoFetch: boolean
  fetchMinutes: number
}
export const syncDefaults: SyncOptions = { refreshSeconds: 5, autoFetch: true, fetchMinutes: 5 }
export const refreshRange = { min: 1, max: 300 }
export const fetchRange = { min: 1, max: 1440 }
export type Revision = { id: string; work: number; refs: number; head: number; warning: number; sweep: number }
export type ChangeTotals = { count: number; additions: number; deletions: number; base: string; limited: boolean }
export type Update = { totals?: ChangeTotals; revision: Revision; partial: boolean; fetchFailed: boolean }
