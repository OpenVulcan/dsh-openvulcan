export const accountPath = '/api/openvulcan/accounts'
export const accountPrefix = 'ov-account-'
export const platformId = 'deepseek-account'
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
