import { LlmAdapter, LlmError, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { enabled, type Visibility } from '../core/catalog.ts'
import { mock } from './catalog.ts'

const reply = {
  echo: (input: string) => 'Mock Echo · ' + input,
  count: (input: string) => 'Mock Count · ' + Array.from(input).length,
} satisfies Record<(typeof mock.models)[number]['id'], (text: string) => string>

export class MockAdapter extends LlmAdapter {
  constructor(private readonly visibility: () => Visibility) {
    super()
  }

  override providerInfo(provider: string) {
    return { id: provider, name: mock.name }
  }

  override async listModels(provider: string) {
    const flags = this.visibility()
    return mock.models.filter(model => provider === mock.id && enabled(mock, model, flags))
      .map(model => ({ ...model, provider, inputModalities: ['text'] as const }))
  }

  override async resolveModel(provider: string, id: string, signal?: AbortSignal) {
    signal?.throwIfAborted()
    const model = (await this.listModels(provider)).find(item => item.id === id)
    if (!model) throw new LlmError('Unknown or disabled OpenVulcan mock model: ' + id, 'UNKNOWN_MODEL')
    return { ...model, context: { contextWindow: 1_000_000 } }
  }

  override async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const { provider, model, messages, signal } = options
    const route = await this.resolveModel(provider, model, signal)
    // Harness can append a runtime reminder with the same role as the human message.
    // Harness 可能在用户消息后追加同为 user 角色的运行时提醒。
    const user = messages.findLast(message => message.role === 'user'
      && (!message.source || message.source.kind === 'user'))
    const input = user?.content.filter(part => part.type === 'text').map(part => part.text).join('') ?? ''
    const text = options.purpose === 'session-title' ? 'OpenVulcan Mock' : reply[route.id](input)
    signal?.throwIfAborted()
    yield { type: 'block-start', index: 0, blockType: 'text' }
    signal?.throwIfAborted()
    yield { type: 'text-delta', index: 0, text }
    signal?.throwIfAborted()
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    signal?.throwIfAborted()
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
