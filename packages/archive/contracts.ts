export const archivePath = '/api/openvulcan/archives'
export interface ArchivedRow {
  id: string
  title?: string
  project?: string
  projectId?: string
  createdAt?: number
  origin?: string
}
export interface ArchiveList { rows: ArchivedRow[]; canDelete: boolean }
export interface DeletionPreview {
  ticket: string
  selected: number
  schedules: number
  related: ArchivedRow[]
  requests: number
  tokens: number
}
export type Issue = 'changed' | 'busy' | 'unreleased' | 'locked' | 'unsupported' | 'saveFailed' | 'scheduleUnavailable' | 'failed'
export interface BatchResult { completed: string[]; issue?: Issue }
