import { openDesignQuota, usageObject } from './extended-quota.ts'
import { parseQuota } from './quota.ts'

type Read = (url: URL) => Promise<string>

function required(value: unknown): asserts value {
  if (!value) throw new Error('Invalid account usage response.')
}
function identity(value: unknown) {
  required(typeof value === 'string' && value.trim().length > 0 && value.length <= 256 && !/[\x00-\x1f]/.test(value))
  return value.trim()
}

// The caller binds the read operation to one credential and one deadline for the complete observation.
// 调用方为完整观测绑定同一账号凭据和同一个截止时间。
export async function queryCommandCodeUsage(read: Read) {
  const origin = 'https://api.commandcode.ai'
  const who = usageObject(JSON.parse(await read(new URL('/alpha/whoami', origin))))
  required(who.success === true)
  identity(usageObject(who.user).id)
  const orgId = who.org == null ? undefined : identity(usageObject(who.org).id)
  function url(path: string, since?: string) {
    const target = new URL(path, origin)
    if (orgId) target.searchParams.set('orgId', orgId)
    if (since) target.searchParams.set('since', since)
    return target
  }
  const [credits, subscription] = await Promise.all([
    read(url('/alpha/billing/credits')),
    read(url('/alpha/billing/subscriptions')),
  ])
  const current = usageObject(JSON.parse(subscription))
  required(current.success === true)
  const sub = current.data == null ? undefined : usageObject(current.data)
  const since = sub?.currentPeriodStart == null || sub.currentPeriodStart === '' ? undefined : identity(sub.currentPeriodStart)
  const summary = await read(url('/alpha/usage/summary', since))
  // Keep numeric lexemes intact across the multi-endpoint observation.
  // 多端点观测拼接保留数值原文，避免大整数或小数失真。
  return parseQuota('commandcode.v1', '{"credits":' + credits + ',"subscription":' + subscription + ',"summary":' + summary + '}')
}

export async function queryOpenDesignUsage(read: Read) {
  const origin = 'https://amr-api.open-design.ai'
  const scope = usageObject(JSON.parse(await read(new URL('/api/v1/wallet/balance', origin))))
  const workspace = identity(scope.workspaceId)
  identity(scope.workspaceMemberId)
  const target = new URL('/api/v1/workspaces/' + encodeURIComponent(workspace) + '/billing/preflight', origin)
  const body = await read(target)
  return openDesignQuota(scope, body)
}
