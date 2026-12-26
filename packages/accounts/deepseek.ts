import { once } from 'node:events'
import { createServer } from 'node:http'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { AuthorizationService } from '@deepseek-ai/dsh-authorization'
import { credentialKey, type CredentialKey, type CredentialProvider } from '@deepseek-ai/dsh-credentials'
import { DeepSeekAccount } from '@deepseek-ai/dsh-deepseek-account'
import { APP_IDENTITY } from '@deepseek-ai/dsh-llm'

export { platformId } from './contracts.ts'
export const officialId = 'deepseek-official'
const grant = credentialKey('deepseek-account-platform', 'default')
const device = credentialKey('deepseek-account-platform', 'device')
type Store = Pick<CredentialProvider, 'readRecord' | 'modifyRecord' | 'describeRecord' | 'deleteRecord'>
export const platformKey = (id: string) => credentialKey('openvulcan-deepseek', id)
const client = () => ({ version: APP_IDENTITY.version, locale: Intl.DateTimeFormat().resolvedOptions().locale,
  timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60 })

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

  async credential(url: string) { return (await this.ready).resolveRequestCredential(url) }
  async signOut() { await (await this.ready).signOut(client()) }
}
