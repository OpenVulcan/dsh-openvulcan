import { SpeechSynthesisError } from '@deepseek-ai/dsh-text-to-speech'
import type { SynthesisProvider, SynthesisProviderId } from '@deepseek-ai/dsh-text-to-speech/types'

export interface SpeechBytes { data: Uint8Array; mimeType: string }

export function miniMaxSpeaker(id: string, name: string, voices: readonly string[], enabled: () => boolean,
  speak: (text: string, voice: string, signal: AbortSignal) => Promise<SpeechBytes>): SynthesisProvider {
  if (!voices.length) throw new Error('MiniMax speech requires a voice.')
  return {
    info: { id: id as SynthesisProviderId, name, location: 'cloud',
      audio: { encoding: 'pcm-s16le', sampleRate: 32000 }, maxCharacters: 5000, voices },
    async *synthesize(input, signal) {
      signal.throwIfAborted()
      if (!enabled()) throw new SpeechSynthesisError('service-unavailable', 'MiniMax speech is disabled.')
      if (!voices.includes(input.voice) || !input.text.trim() || input.text.length > 5000) {
        throw new SpeechSynthesisError('text-rejected', 'Invalid MiniMax speech input.')
      }
      try {
        const result = await speak(input.text, input.voice, signal)
        signal.throwIfAborted()
        if (result.mimeType !== 'audio/pcm' || !result.data.byteLength || result.data.byteLength % 2 !== 0) {
          throw new Error('Expected mono PCM16 audio.')
        }
        yield result.data
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof SpeechSynthesisError) throw error
        throw new SpeechSynthesisError('service-error', 'MiniMax speech did not complete.')
      }
    },
  }
}
