export const accountPath = '/api/openvulcan/accounts'
export const accountPrefix = 'ov-account-'
export const platformId = 'deepseek-account'
export const codexId = 'openai-codex'
export const usagePath = accountPath + '/codex-usage'

export interface Quota {
  plan?: string
  credits?: string
  observed: number
  windows: { name: string; slot: 'primary' | 'secondary'; remaining: number; seconds?: number; reset?: number }[]
}
export interface AccountRow {
  id: string
  provider: string
  label: string
  ready: boolean
  blocked: boolean
}
export interface AccountSource {
  id: string
  name: string
  endpoint?: string
  binding: string
  key: boolean
  oauth: boolean
  interactive: boolean
  codexUsage?: boolean
}
export interface Challenge {
  id: string
  url?: string
  message?: string
  code?: string
  input?: 'text' | 'secret' | 'select' | 'manual_code'
  choices?: readonly { id: string; label: string }[]
  step?: number
}
export interface AccountDirectory {
  sources: AccountSource[]
  accounts: AccountRow[]
  challenge?: Challenge
  failed?: string
}
