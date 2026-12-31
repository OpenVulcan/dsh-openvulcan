import type { SettingsNamespaceView } from '@deepseek-ai/dsh-settings/types'
import { section } from '../core/catalog.ts'
import type { DirectoryRemote } from '../harness/directory.ts'
import type { MediaProvider } from '../media/catalog.ts'
import { readMediaStream, type MediaStep } from '../model-catalog/media-stream.ts'
import { catalogPath } from '../model-catalog/routes.ts'
import { mediaTree } from './media-tree.ts'

type Voice = { id: string; name: string }
interface Voices {
  textToSpeech?: { providers: Voice[]; selected: string }
  speechToText?: { providers: Voice[]; automatic: boolean }
}
interface State {
  directory?: { providers: MediaProvider[]; available: ReturnType<typeof mediaTree>; support: ReturnType<typeof mediaTree> }
  step?: MediaStep
  failed?: boolean
  voices?: Voices
  voicePending?: boolean
  voiceFailed?: boolean
}

function request(action: string, signal: AbortSignal, options = {}) {
  return fetch(catalogPath, {
    method: 'POST', cache: 'no-store', redirect: 'error', signal,
    headers: { 'X-OpenVulcan': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...options }),
  })
}

// Page switches share pending reads and their derived trees. Only the client owns this
// presentation cache. Execution never uses it to select or authorize an account.
// 同一客户端跨页复用进行中的读取和分类结果。此缓存只用于展示，不参与执行时的账号选择或授权。
export class MediaDirectory {
  private state: State = {}
  private listeners = new Set<() => void>()
  private models?: AbortController
  private speech?: AbortController
  private timer?: ReturnType<typeof setTimeout>
  private configuration?: string
  private visits = 0
  private voiceVisits = 0

  snapshot = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private update(patch: State) {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }

  // Theme, sorting and AI defaults share a namespace with the account and routing settings.
  // 主题、排序和 AI 偏好与账号、路由在同一命名空间，仅比较影响目录的字段。
  configure(namespaces: readonly Pick<SettingsNamespaceView, 'ns' | 'value'>[]) {
    const settings = namespaces.find(n => n.ns === section)?.value as Record<string, unknown> | undefined
    const key = JSON.stringify([settings?.modelAccounts, settings?.mediaAccountChoices, settings?.mediaManifest])
    if (this.configuration !== undefined && key !== this.configuration) this.invalidate()
    this.configuration = key
  }

  attach(remote: DirectoryRemote) {
    const off = [
      remote.$on('credentials/record-updated', this.invalidate),
      remote.$on('credentials/reference-updated', this.invalidate),
      remote.$on('llm/adapters-updated', this.invalidate),
      remote.$on('llm/models-updated', this.invalidate),
      remote.$on('settings/document-updated', ns => {
        if (ns === 'text-to-speech' || ns === 'speech-to-text') this.invalidateVoice()
        else if (![section, 'ui-settings-general', 'locale', 'agent-default-model', 'auxiliary-model', 'web'].includes(ns)) this.invalidate()
      }),
    ]
    return () => {
      off.forEach(stop => stop())
      clearTimeout(this.timer)
      this.timer = undefined
      this.models?.abort()
      this.speech?.abort()
      this.models = this.speech = undefined
      this.state = {}
      this.configuration = undefined
      this.listeners.clear()
    }
  }

  watch(voice: boolean) {
    this.visits++
    if (voice) this.voiceVisits++
    this.load()
    return () => {
      this.visits--
      if (voice) this.voiceVisits--
    }
  }

  // Host changes can emit a burst of credential, adapter and settings events.
  // 一次配置变更可同时触发凭据、适配器和设置通知，合并后只读一次。
  invalidate = () => {
    this.models?.abort()
    this.speech?.abort()
    this.models = this.speech = undefined
    this.state = {}
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = undefined
      this.load()
    }, 60)
    this.update({})
  }

  invalidateVoice = () => {
    this.speech?.abort()
    this.speech = undefined
    this.update({ voices: undefined, voicePending: false, voiceFailed: false })
    this.loadVoice()
  }

  refresh = () => {
    if (this.models) return
    clearTimeout(this.timer)
    this.timer = undefined
    this.load(true)
  }

  private load(refresh = false) {
    if (!this.visits || this.timer) return
    if (!this.models && (refresh || !this.state.directory)) {
      const { signal } = this.models = new AbortController()
      this.update({ step: 'mediaLoadCatalog', failed: false })
      void request('media', signal, { support: true, stream: true, refresh })
        .then(response => readMediaStream(response, step => {
          if (!signal.aborted && this.state.step !== step) this.update({ step })
        }))
        .then(providers => {
          if (signal.aborted) return
          const directory = { providers, available: mediaTree(providers), support: mediaTree(providers, true) }
          this.models = undefined
          this.update({ directory, step: undefined })
        }).catch(() => {
          if (signal.aborted) return
          this.models = undefined
          this.update({ failed: true, step: undefined })
        })
    }
    this.loadVoice(refresh)
  }

  private loadVoice(refresh = false) {
    if (!this.voiceVisits || this.timer || this.speech || (!refresh && this.state.voices)) return
    const { signal } = this.speech = new AbortController()
    this.update({ voicePending: true, voiceFailed: false })
    void request('voice-providers', signal).then(async response => {
      if (!response.ok) throw new Error('Voice providers unavailable.')
      const voices = await response.json()
      if (signal.aborted) return
      this.speech = undefined
      this.update({ voices, voicePending: false })
    }).catch(() => {
      if (signal.aborted) return
      this.speech = undefined
      this.update({ voiceFailed: true, voicePending: false })
    })
  }
}
