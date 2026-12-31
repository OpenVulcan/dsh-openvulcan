import type { PlanModel } from '../provider-chatgpt/contracts.ts'
import type { ModelApi, PlanPolicy, UsageSpec } from '../model-catalog/runtime.ts'

export const isStepPlan = (id: string) => id === 'stepfun-plan-cn' || id === 'stepfun-plan-global'
export const accountPath = '/api/openvulcan/accounts'
// Reserve only routes with a known credential owner. A catalog cannot declare
// an arbitrary adapter as a destination for an existing account's API key.
// 凭据归属只在代码中声明，签名清单不能为原有账号指定新的凭据接收方。
const nativeCatalogs = {
  deepseek: ['deepseek'],
  minimax: ['minimax', 'minimax-cn'],
  moonshotai: ['kimi-coding'],
  opencode: ['opencode-go'],
  qwen: ['qwen-token-plan', 'qwen-token-plan-cn', 'qwen-token-plan-individual', 'qwen-token-plan-individual-cn'],
  xiaomi: ['xiaomi', 'xiaomi-token-plan-cn', 'xiaomi-token-plan-sgp', 'xiaomi-token-plan-ams'],
}
export const supplementCatalogs: ReadonlyMap<string, string> = new Map(Object.entries(nativeCatalogs)
  .flatMap(([brand, services]) => services.map(id => [id, brand] as const)))
export const supplementOwners: ReadonlyMap<string, string> = new Map([...supplementCatalogs.keys()]
  .map(id => ['openvulcan-' + id, id]))
export const goSupplementId = 'openvulcan-opencode-go'
export function originalAccountId(id: string, info?: AccountDirectory | null) {
  const owner = supplementOwners.get(id)
  return owner && !info?.sources.some(s => s.id === id) ? owner : id
}

export function accountRouteIds(id: string, info?: AccountDirectory | null) {
  const ids = [id]
  for (const [route, owner] of supplementOwners) {
    if (id === owner && originalAccountId(route, info) === owner) ids.push(route)
  }
  return ids
}

export const accountPrefix = 'ov-account-'
// A stale model snapshot may still contain an adapter whose account was just removed.
// 账号目录不可用或刚删除账号时，旧模型快照里的内部路由不能成为独立入口。
export function unboundAccount(id: string, info?: AccountDirectory | null) {
  return id.startsWith(accountPrefix) && !info?.accounts.some(row => row.id === id) && !info?.sources.some(s => s.id === id)
}
export const originalScope = 'openvulcan-account-names'
export const platformId = 'deepseek-account'
export const codexId = 'openai-codex'
export const usagePath = accountPath + '/usage'

// The login service is owned by Harness. It has no catalog URL or API key.
// 登录账号由 Harness 查询，不给清单新增可指定地址的协议。
export const platformUsage = {
  providerId: platformId, protocol: 'dsh-account', card: 'balance', bar: 'balance', refreshSeconds: 300,
} as const
// Management grants are host-owned. Catalog updates cannot change their destination.
// 管理授权由宿主持有，清单更新不能改变凭据发送地址。
export const qwenUsage = {
  providerId: 'qwen-token-plan-individual-cn', protocol: 'qianwen-personal', card: 'windows', bar: 'tightest', refreshSeconds: 300,
} as const
export type AccountUsageSpec = UsageSpec | typeof platformUsage | typeof qwenUsage
export function qwenPersonal(source?: Pick<AccountSource, 'id' | 'tokenPlan' | 'endpoint'>) {
  return source?.id === qwenUsage.providerId && source.tokenPlan === true &&
    source.endpoint === 'https://token-plan.maas.qianwenaiapi.com'
}
export interface Quota {
  accountName?: string
  bonusWallets?: { amount: string; currency: string }[]
  plan?: string
  planExpires?: number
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
    standardCredits?: number
    used?: string
    unit?: 'USD' | 'requests' | 'credits'
    unlimited?: boolean
    available?: boolean
    seconds?: number
    reset?: number
    expires?: number
  }[]
}
export const directInputs = ['audio', 'file', 'video'] as const
export type DirectInput = typeof directInputs[number]
export const directSettings = { audio: 'nativeAudio', file: 'nativePdf', video: 'nativeVideo' } as const

export interface AccountRow {
  unnamed?: true
  id: string
  provider: string
  label: string
  workspaceId?: string
  ready: boolean
  blocked: boolean
  hasKey?: boolean
  offeredModels?: string[]
  directInputs?: Record<string, DirectInput[]>
  listingFailed?: boolean
  planModels?: Omit<PlanModel, 'spec'>[]
}
export const serviceLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ServiceLimit = {
  contextWindow?: number
  maxTokens?: number
  forceAdaptiveThinking?: boolean
  reasoningEfforts?: false | Partial<Record<typeof serviceLevels[number], string | null>>
}
export interface AccountSource {
  credits?: PlanPolicy['credits']
  custom?: true
  anthropicModels?: 'all' | string[]
  tokenPlan?: true
  modelApis?: ModelApi[]
  modelLimits?: Record<string, { contextWindow: number; maxTokens?: number; api?: ModelApi }>
  maintained?: boolean
  managed?: boolean
  models?: { id: string; name: string; inputModalities?: readonly string[] }[]
  id: string
  name: string
  originalLabel?: string
  nativeCredential?: boolean
  hasProfile?: boolean
  endpoint?: string
  binding: string
  key: boolean
  deviceLogin?: boolean
  oauth: boolean
  interactive: boolean
  usage?: AccountUsageSpec
  usageNamespace?: string
}

export function canOmitName(source: Pick<AccountSource, 'custom' | 'originalLabel' | 'id'>,
  rows: readonly Pick<AccountRow, 'id' | 'provider' | 'unnamed'>[], editing?: string) {
  return !!source.custom && (editing === source.id || !!source.originalLabel) &&
    !rows.some(row => row.provider === source.id && row.id !== editing && row.unnamed)
}

// Only offer the sign-in method supported by this route. Manual keys and
// ChatGPT grants have their own submission paths.
// 按当前入口提供登录方式。直接填密钥和 ChatGPT 授权各有独立提交流程。
export function signInMethod(source: AccountSource) {
  if (source.id === platformId) return 'platform'
  if (source.oauth) return 'oauth'
  if (source.interactive) return 'api_key'
}

export interface Challenge {
  id: string
  usage?: true
  addition?: { provider: string; label: string }
  url?: string
  message?: string
  code?: string
  input?: 'text' | 'secret' | 'select' | 'manual_code'
  choices?: readonly { id: string; label: string }[]
  step?: number
}
export interface AccountDirectory {
  pendingPlan?: { id: string; authorizationUrl: string }
  sources: AccountSource[]
  accounts: AccountRow[]
  challenge?: Challenge
  failed?: string
  usageFailure?: { id: string; reason: 'loginFailed' | 'timeout' | 'qwenNoPlan' }
}
