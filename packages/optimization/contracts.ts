export const analysisPath = '/api/openvulcan/session-optimization'
export const categories = ['prompt', 'assistant', 'calls', 'results', 'reasoning', 'streams', 'media', 'context', 'catalog', 'compaction', 'memory', 'other'] as const
export type Category = typeof categories[number]
export type Counts = Record<Category, number>
export interface Breakdown {
  logical: number
  counts: Counts
  events: number
  title?: string
}

export interface SessionRow {
  id: string
  key: string
  project?: string
  title?: string
  archived: boolean
  blank?: boolean
  detached?: boolean
  removable?: boolean
  created: number
  disk?: number
  partialDisk?: boolean
  currentDisk?: number
  unavailable?: 'unsupported' | 'unwritten' | 'migration' | 'encoding' | 'invalid' | 'changed' | 'failed'
}

export interface Listing { rows: SessionRow[]; skippedProjects: number; cleanupIssue?: 'incomplete'|'noCleanup' }
export interface Removal { removed: string[] }

export function diskTotals(rows: SessionRow[], skippedProjects: number) {
  let total = 0, current = 0, known = false, incomplete = skippedProjects > 0
  for (const row of rows) {
    if (row.unavailable==='unwritten') continue
    if (row.partialDisk || row.disk==null) incomplete = true
    if (row.currentDisk==null) continue
    known = true
    total += row.disk ?? row.currentDisk
    current += row.currentDisk
  }
  return {total:known ? total : undefined,current,history:total-current,incomplete}
}

export type Issue = 'changed' | 'unsupported' | 'busy' | 'invalid' | 'failed' | 'cancelled'
export type Outcome = { result: Breakdown } | { issue: Issue }
export const batchLimit = 512
export interface Update { key: string; outcome: Outcome }
export interface Progress { key: string; index: number; bytes: number; logical: number }
export interface Batch { updates: Update[]; progress?: Progress; done: boolean }
export type Reply = Batch | { issue: Issue }
