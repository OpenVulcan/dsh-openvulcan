import { createModels, type CredentialStore, type Provider } from '@earendil-works/pi-ai'
import type { Challenge } from './contracts.ts'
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

  platform(id: string, account: PlatformLogin, notify: () => void) {
    if (this.pending) throw new Error('Login in progress.')
    const controller = this.pending = new AbortController()
    this.failed = undefined
    this.challenge = { id }
    void account.login(controller.signal, url => {
      if (this.pending === controller) this.challenge = { id, url }
    }).catch(() => {
      if (!controller.signal.aborted) this.failed = id
    }).finally(() => {
      if (this.pending !== controller) return
      this.pending = this.challenge = undefined
      notify()
    })
  }

  start(id: string, provider: Provider, credentials: CredentialStore, method: 'api_key' | 'oauth', notify: () => void) {
    if (this.pending) throw new Error('Login in progress.')
    const controller = this.pending = new AbortController()
    this.failed = undefined
    this.challenge = { id }
    const models = createModels({ credentials, authContext: localAuth })
    models.setProvider(provider)
    void models.login(id, method, {
      signal: controller.signal,
      notify: event => {
        if (controller.signal.aborted || !this.challenge) return
        const view = this.challenge
        if (event.type === 'auth_url') { view.url = event.url; view.message = event.instructions }
        else if (event.type === 'device_code') { view.url = event.verificationUri; view.code = event.userCode }
        else if (!view.input) view.message = event.message
      },
      prompt: prompt => new Promise<string>((resolve, reject) => {
        const signal = prompt.signal ? AbortSignal.any([prompt.signal, controller.signal]) : controller.signal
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
    }).catch(() => {
      if (!controller.signal.aborted) this.failed = id
    }).finally(() => {
      if (this.pending !== controller) return
      this.pending = this.respond = this.challenge = undefined
      notify()
    })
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
