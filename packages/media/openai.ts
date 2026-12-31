import type { Context } from '@deepseek-ai/cordis'
import { mediaAccountChoice, openAIBaseURL, openAIKey, openAIProfile } from './access.ts'
import { apiKey, mediaAccounts, type MediaIndex } from './local.ts'

// Both account types must still belong to the official route. Disabling the original
// credential does not disable separately registered accounts.
// 两种账号都必须绑定官方线路，关闭原有凭据不影响独立账号。
async function officialAccounts(ctx: Context, index?: MediaIndex) {
  if (!openAIProfile(ctx)) return []
  return (await mediaAccounts(ctx, undefined, 'openai', index))
    .filter(row => row.origin + row.basePath === openAIBaseURL + '/')
}

export async function openAIAccounts(ctx: Context, index?: MediaIndex) {
  try {
    return (await officialAccounts(ctx, index)).map(({ account, label }) => ({ account, label }))
  } catch {
    return []
  }
}

export function imageAccounts(ctx: Context, key: string, rows: Awaited<ReturnType<typeof openAIAccounts>>) {
  const preference = mediaAccountChoice(ctx, key)
  return preference ? rows.filter(row => row.account === preference) : rows
}

export async function openAIAccountKey(ctx: Context, account: string) {
  const row = (await officialAccounts(ctx).catch(() => [])).find(r => r.account === account)
  if (!row) throw new Error('The selected OpenAI account is unavailable.')
  return row.profile ? apiKey(ctx, row) : openAIKey(ctx)
}
