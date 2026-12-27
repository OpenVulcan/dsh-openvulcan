import { createModels, type CredentialStore, type Credential, type Provider } from '@earendil-works/pi-ai'
import { stepLogin } from './stepfun.ts'
import { isStepPlan, type Challenge } from './contracts.ts'
import { isMiniMax, miniMaxLogin } from './minimax.ts'
import type { Profile } from './store.ts'
import type { PlatformLogin } from './deepseek.ts'

// Never consult global API keys as a substitute for a selected account.
// 显式选择的账号不可回退到全局环境凭据。
export const localAuth = { env: async () => undefined, fileExists: async () => false }

export class ProviderLogin {
  challenge?: Challenge
  failed?: string
  private pending?: AbortController
  private respond?: (value: string) => void
  private step = 0

  private run(view: Challenge, notify: () => void, task: (signal: AbortSignal) => Promise<unknown>) {
    if (this.pending) throw new Error('Login in progress.')
    const controller = this.pending = new AbortController()
    this.failed = undefined
    this.challenge = view
    void task(controller.signal).catch(() => {
      if (!controller.signal.aborted) this.failed = view.id
    }).finally(() => {
      if (this.pending !== controller) return
      this.pending = this.respond = this.challenge = undefined
      notify()
    })
  }

  platform(id: string, account: PlatformLogin, notify: () => void) {
    this.run({ id }, notify, signal => account.login(signal, url => {
      if (!signal.aborted) this.challenge = { id, url }
    }))
  }

  device({ id, provider, label }: Profile, save: (auth: Credential, signal: AbortSignal) => Promise<void>,
    notify: () => void) {
    const view: Challenge = { id, addition: { provider, label } }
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
    const models = createModels({ credentials, authContext: localAuth })
    models.setProvider(provider)
    this.run({ id }, notify, active => models.login(id, method, {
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
          this.challenge = { id }
          resolve(value)
        }
      }),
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
