import { createModels, InMemoryCredentialStore, type CredentialStore, type Credential, type Provider } from '@earendil-works/pi-ai'
import { stepLogin } from './stepfun.ts'
import { isStepPlan, type AccountDirectory, type Challenge } from './contracts.ts'
import { QwenPlanMissing } from './qianwen.ts'
import { isMiniMax, miniMaxLogin } from './minimax.ts'
import type { Profile } from './store.ts'
import { PlatformLogin, platformKey } from './deepseek.ts'

// Never consult global API keys as a substitute for a selected account.
// 显式选择的账号不可回退到全局环境凭据。
export const localAuth = { env: async () => undefined, fileExists: async () => false }

type SaveGrant = (auth: Credential, signal: AbortSignal) => Promise<void>
const addition = ({ id, provider, label }: Profile): Challenge => ({ id, addition: { provider, label } })

export class ProviderLogin {
  challenge?: Challenge
  failed?: string
  usageFailure?: AccountDirectory['usageFailure']
  private pending?: AbortController
  private respond?: (value: string) => void
  private step = 0

  private run(view: Challenge, notify: () => void, task: (signal: AbortSignal) => Promise<unknown>) {
    if (this.pending) throw new Error('Login in progress.')
    const controller = this.pending = new AbortController()
    this.failed = undefined
    this.usageFailure = undefined
    this.challenge = view
    void task(controller.signal).catch(error => {
      if (controller.signal.aborted) return
      if (view.usage) this.usageFailure = { id: view.id, reason: error instanceof QwenPlanMissing
        ? 'qwenNoPlan' : error?.name === 'TimeoutError' ? 'timeout' : 'loginFailed' }
      else this.failed = view.id
    }).finally(() => {
      if (this.pending !== controller) return
      this.pending = this.respond = this.challenge = undefined
      notify()
    })
  }

  usage(id: string, notify: () => void, task: (signal: AbortSignal, present: (url: string) => void) => Promise<void>) {
    const view: Challenge = { id, usage: true }
    this.run(view, notify, signal => task(signal, url => { view.url = url }))
  }

  platform(id: string, account: PlatformLogin, notify: () => void) {
    this.run({ id }, notify, signal => account.login(signal, url => {
      if (!signal.aborted) this.challenge = { id, url }
    }))
  }

  addPlatform(row: Profile, store: ConstructorParameters<typeof PlatformLogin>[0],
    save: (signal: AbortSignal) => Promise<void>, notify: () => void) {
    const view = addition(row)
    this.run(view, notify, async signal => {
      // DeepSeek writes its own grant. Use a private callback until the profile is committed.
      // 原生登录自行保存授权。账号提交前仅启动临时回调，失败时清理本次授权。
      const life = new AbortController()
      const account = new PlatformLogin(store, row.id, life.signal, () => {})
      try {
        await account.login(signal, url => { view.url = url })
        signal.throwIfAborted()
        await save(signal)
      } catch (error) {
        await store.deleteRecord(platformKey(row.id))
        throw error
      } finally { life.abort() }
    })
  }

  device(row: Profile, save: SaveGrant, notify: () => void) {
    const view = addition(row)
    const { provider } = row
    if (isStepPlan(provider)) return this.run(view, notify, async signal => {
      const key = await stepLogin(provider, signal, url => { view.url = url })
      signal.throwIfAborted()
      await save({ type: 'api_key', key }, signal)
    })
    if (!isMiniMax(provider)) throw new Error('Unsupported device login.')
    const oauth = miniMaxLogin(provider)
    this.run(view, notify, async signal => {
      const auth = await oauth.login({
        signal,
        notify(event) {
          if (event.type === 'device_code' && !signal.aborted) {
            view.url = event.verificationUri
            view.code = event.userCode
          }
        },
        async prompt() { throw new Error('Unexpected device prompt.') },
      })
      signal.throwIfAborted()
      await save(auth, signal)
    })
  }

  start(id: string, provider: Provider, credentials: CredentialStore, method: 'api_key' | 'oauth', notify: () => void) {
    this.authorize({ id }, provider, credentials, method, notify)
  }

  addProvider(row: Profile, provider: Provider, method: 'api_key' | 'oauth', save: SaveGrant, notify: () => void) {
    // The SDK writes credentials as part of login. Keep that write private until the route is revalidated.
    // SDK 登录会自动写凭据。先写到临时内存，复核入口后再提交到正式凭据库。
    this.authorize(addition(row), provider, new InMemoryCredentialStore(), method, notify, save)
  }

  private authorize(view: Challenge, provider: Provider, credentials: CredentialStore, method: 'api_key' | 'oauth',
    notify: () => void, save?: SaveGrant) {
    const { id, addition } = view
    const models = createModels({ credentials, authContext: localAuth })
    models.setProvider(provider)
    this.run(view, notify, active => models.login(provider.id, method, {
      signal: active,
      notify: event => {
        if (active.aborted || !this.challenge) return
        const view = this.challenge
        if (event.type === 'auth_url') { view.url = event.url; view.message = event.instructions }
        else if (event.type === 'device_code') { view.url = event.verificationUri; view.code = event.userCode }
        else if (!view.input) view.message = event.message
      },
      prompt: prompt => new Promise<string>((resolve, reject) => {
        const signal = prompt.signal ? AbortSignal.any([prompt.signal, active]) : active
        signal.throwIfAborted()
        const step = ++this.step
        this.challenge = { ...this.challenge, id, step, input: prompt.type, message: prompt.message,
          choices: prompt.type === 'select' ? prompt.options : undefined }
        const abort = () => {
          if (this.challenge?.step === step) this.respond = undefined
          reject(new Error('Login cancelled.'))
        }
        signal.addEventListener('abort', abort, { once: true })
        this.respond = value => {
          signal.removeEventListener('abort', abort)
          this.respond = undefined
          this.challenge = { id, addition }
          resolve(value)
        }
      }),
    }).then(async auth => {
      active.throwIfAborted()
      if (save) await save(auth, active)
    }))
  }

  answer(id: string, step: unknown, input: unknown) {
    if (!this.respond || id !== this.challenge?.id || this.challenge.step !== step ||
      typeof input !== 'string') throw new Error('Login prompt no longer available.')
    this.respond(input)
  }

  cancel() {
    this.pending?.abort()
    this.pending = this.respond = this.challenge = undefined
  }
}
