import { once } from 'node:events'
import { createServer } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { AuthorizationService } from '@deepseek-ai/dsh-authorization'
import { credentialKey, type CredentialKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import { DeepSeekAuth } from '@deepseek-ai/dsh-deepseek-auth'
import { PUBLIC_BASE_URL } from '@deepseek-ai/dsh-llm-deepseek'
import type { Quota } from './contracts.ts'
import { APP_IDENTITY } from '@deepseek-ai/dsh-llm'

export { platformId } from './contracts.ts'
export const officialId = 'deepseek-official'
const grant = credentialKey('deepseek-account-platform', 'default')
const device = credentialKey('deepseek-account-platform', 'device')
type Store = Pick<CredentialProvider, 'readRecord' | 'modifyRecord' | 'describeRecord' | 'deleteRecord'>
export const platformKey = (id: string) => credentialKey('openvulcan-deepseek', id)
const client = () => ({ version: APP_IDENTITY.version, locale: Intl.DateTimeFormat().resolvedOptions().locale,
  timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60 })

// The host returns null when a grant changes mid-flight. Never show data
// for the previous login, or combine its wallets with another identity.
// 登录发生变化时宿主返回 null，丢弃整次读取以免串号。
export async function platformQuota(account: Pick<DeepSeekAccount, 'getBalance' | 'getProfile'>): Promise<Quota | null> {
  const meta = client()
  const [balance, profile] = await Promise.all([
    account.getBalance(meta), account.getProfile(meta).catch(() => undefined),
  ])
  if (!balance || profile === null) return null
  if (balance.status !== 'ready') throw new Error('Account balance lookup failed.')
  const wallet = (w: typeof balance.value[number]) => ({ currency: w.currency, amount: w.balance })
  const balances = balance.value.map(wallet)
  const bonusWallets = balance.bonusWallets.filter(w => Number(w.balance) > 0).map(wallet)
  return {
    observed: Date.now(), windows: [], balances, bonusWallets,
    accountName: profile?.status === 'ready' ? profile.value.name?.trim() || undefined : undefined,
    available: balances.length > 0 || bonusWallets.length > 0,
  }
}

// The native service owns the complete login protocol but always addresses
// "default". Scope that address and all authorization events to this account.
// 原生服务固定使用 default。每个新增账号单独隔离授权事件和凭据地址，共用设备标识。
export class PlatformLogin {
  private readonly scope = new Context()
  private readonly ready: Promise<DeepSeekAccount>

  constructor(store: Store, id: string, signal: AbortSignal, changed: () => void) {
    const scope = this.scope
    const key = (input: CredentialKey) => {
      if (input === device) return device
      if (input === grant) return platformKey(id)
      throw new Error('Unexpected DeepSeek credential scope.')
    }
    scope.provide('credentials', {
      readRecord: name => store.readRecord(key(name)),
      describeRecord: name => store.describeRecord(key(name)),
      async modifyRecord(name, mutate) {
        signal.throwIfAborted()
        let wrote = false
        const record = await store.modifyRecord(key(name), async current => {
          const next = await mutate(current)
          signal.throwIfAborted()
          wrote = next !== undefined
          return next
        })
        if (wrote) scope.emit('credentials/record-updated', name)
        return record
      },
      async deleteRecord(name) {
        signal.throwIfAborted()
        if (name !== grant) throw new Error('Unexpected DeepSeek credential deletion.')
        const result = await store.deleteRecord(key(name))
        scope.emit('credentials/record-updated', name)
        return result
      },
    } satisfies Store)
    scope.on('credentials/record-updated', name => { if (name === grant) changed() })
    const server = createServer((request, response) => {
      void scope.waterfall('webserver/request', request, response, async () => {
        response.writeHead(404).end()
      }).catch(() => response.destroy())
    })
    scope.provide('webServer', server)
    scope.effect(() => () => { server.close() }, 'Account callback')
    this.ready = (async () => {
      await scope.plugin(AuthorizationService)
      await scope.plugin(DeepSeekAuth)
      await scope.plugin(DeepSeekAccount)
      await scope.fiber.await()
      return scope.deepseekAccount
    })()
    void this.ready.catch(() => {})
    signal.addEventListener('abort', () => { void scope.fiber.dispose() }, { once: true })
    this.server = server
  }

  private readonly server: ReturnType<typeof createServer>

  async login(signal: AbortSignal, show: (url: string) => void) {
    const account = await this.ready
    signal.throwIfAborted()
    if ((await account.getState()).status !== 'signed-out') throw new Error('Account already connected.')
    this.server.listen(0, '127.0.0.1')
    try {
      await once(this.server, 'listening', { signal })
      const address = this.server.address()
      if (!address || typeof address === 'string') throw new Error('Missing callback address.')
      const started = await account.startSignIn(client(), 'http://127.0.0.1:' + address.port, 'web')
      if (!started.attempt) throw new Error('Could not start sign-in.')
      try {
        for await (const { state } of account.watchState(signal)) {
          const attempt = state.attempt
          if (!attempt || attempt.id !== started.attempt.id) break
          if (attempt.phase === 'waiting-browser' && attempt.authorizeUrl) show(attempt.authorizeUrl)
          if (attempt.phase === 'succeeded') return
          if (['expired', 'failed', 'cancelled'].includes(attempt.phase)) break
        }
      } finally {
        if (signal.aborted) await account.cancelSignIn(started.attempt.id)
      }
      throw new Error('Sign-in did not complete.')
    } finally { this.server.close() }
  }

  async quota() { return platformQuota(await this.ready) }
  async credential(url: string) {
    await this.ready
    // Bind the isolated grant to the public deployment. Never bill an API key.
    // 附加账号只允许使用自身授权访问官方服务，不回退到 API 密钥。
    const auth = await this.scope.deepseekAuth.authorize({
      consumer: 'openvulcan-model-manager', accepts: ['account'], billing: 'account',
      connections: { account: { baseURL: PUBLIC_BASE_URL } }, destination: { url },
    })
    if (!auth) return
    const { headers, credentialHeaders, revoked, reject } = auth
    if (!revoked || !reject) throw new Error('DeepSeek account authorization cannot be revoked.')
    return { headers, credentialHeaders, revoked, reject }
  }
  async signOut() { await (await this.ready).signOut(client()) }
}
