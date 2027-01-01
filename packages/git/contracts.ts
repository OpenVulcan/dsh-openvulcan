export const gitPath = '/api/openvulcan/git'
export const feature = 'openvulcan-git'
export const official = '@deepseek-ai/dsh-experimental-forge-bundle'
export type Phase = 'waiting' | 'loading' | 'active' | 'restart' | 'conflict' | 'unsupported' | 'error'
export type Change = { path: string; old?: string; index: string; work: string }
export type Status = {
  root: string
  branch: string
  head: string
  upstream?: string
  ahead: number
  behind: number
  changes: Change[]
  repositories: string[]
  model?: string
  version: string
}
export type History = { id: string; subject: string; author: string; date: string }
export type Action =
  | 'repositories'
  | 'wait'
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
  offset?: number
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
