import type { UsageSpec } from '../model-catalog/runtime.ts'

export const accountPath = '/api/openvulcan/accounts'
export const goSupplementId = 'openvulcan-opencode-go'
export const accountPrefix = 'ov-account-'
export const originalScope = 'openvulcan-account-names'
export const platformId = 'deepseek-account'
export const codexId = 'openai-codex'
export const usagePath = accountPath + '/usage'

export interface Quota {
  plan?: string
  credits?: string
  observed: number
  available?: boolean
  balances?: { amount: string; currency: string }[]
  windows: {
    name: string
    slot: 'primary' | 'secondary' | 'weekly' | 'monthly' | 'billing' | 'rolling'
    remaining?: number
    amount?: string
    total?: string
    used?: string
    unit?: 'USD' | 'requests' | 'credits'
    unlimited?: boolean
    available?: boolean
    seconds?: number
    reset?: number
    expires?: number
  }[]
}
export interface AccountRow {
  id: string
  provider: string
  label: string
  ready: boolean
  blocked: boolean
}
export interface AccountSource {
  managed?: boolean
  models?: { id: string; name: string }[]
  id: string
  name: string
  originalLabel?: string
  endpoint?: string
  binding: string
  key: boolean
  oauth: boolean
  interactive: boolean
  usage?: UsageSpec
  usageNamespace?: string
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
