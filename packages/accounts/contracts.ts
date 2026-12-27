import type { PlanModel } from '../provider-chatgpt/contracts.ts'
import type { UsageSpec } from '../model-catalog/runtime.ts'

export const isStepPlan = (id: string) => id === 'stepfun-plan-cn' || id === 'stepfun-plan-global'
export const accountPath = '/api/openvulcan/accounts'
export const goSupplementId = 'openvulcan-opencode-go'
export const accountPrefix = 'ov-account-'
export const originalScope = 'openvulcan-account-names'
export const platformId = 'deepseek-account'
export const codexId = 'openai-codex'
export const usagePath = accountPath + '/usage'

// The login service is owned by Harness. It has no catalog URL or API key.
// 登录账号由 Harness 查询，不给清单新增可指定地址的协议。
export const platformUsage = {
  providerId: platformId, protocol: 'dsh-account', card: 'balance', bar: 'balance', refreshSeconds: 300,
} as const
export type AccountUsageSpec = UsageSpec | typeof platformUsage
export interface Quota {
  accountName?: string
  bonusWallets?: { amount: string; currency: string }[]
  plan?: string
  partial?: boolean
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
  hasKey?: boolean
  planModels?: Omit<PlanModel, 'spec'>[]
}
export type ServiceLimit = { contextWindow?: number; maxTokens?: number }
export interface AccountSource {
  modelLimits?: Record<string, { contextWindow: number; maxTokens?: number }>
  maintained?: boolean
  managed?: boolean
  models?: { id: string; name: string; inputModalities?: readonly string[] }[]
  id: string
  name: string
  originalLabel?: string
  nativeCredential?: boolean
  endpoint?: string
  binding: string
  key: boolean
  deviceLogin?: boolean
  oauth: boolean
  interactive: boolean
  usage?: AccountUsageSpec
  usageNamespace?: string
}
export interface Challenge {
  id: string
  addition?: { provider: string; label: string }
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
