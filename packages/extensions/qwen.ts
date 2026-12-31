import { SpeechTranscriptionError } from '@deepseek-ai/dsh-experimental-speech-to-text'
import type { SpeechProvider, SpeechProviderId } from '@deepseek-ai/dsh-experimental-speech-to-text/types'
import { validateWave } from '@deepseek-ai/dsh-experimental-speech-to-text/wave'
import { SpeechSynthesisError } from '@deepseek-ai/dsh-text-to-speech'
import type { SynthesisProvider, SynthesisProviderId } from '@deepseek-ai/dsh-text-to-speech/types'
import { downloadMedia } from '../media/minimax.ts'
import { qwenCharacters, qwenGeneration, qwenRate, qwenSeconds, qwenSpeech,
  qwenSynthesis, qwenTranscription, voicesFor } from '../media/qwen.ts'
import { boundedJSON, object } from './http.ts'

type Authorize = () => Promise<{ base: string; key: string; capture?: import('../media/meter.ts').Capture }>
async function request(authorize: Authorize, path: string, body: object, signal: AbortSignal, audioSeconds?: number) {
  const { base, key, capture } = await authorize()
  signal.throwIfAborted()
  const response = await fetch(base + path, { method: 'POST', redirect: 'error', body: JSON.stringify(body),
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('DashScope speech request rejected.')
  }
  const data = await boundedJSON(response)
  if (!object(data) || !object(data.output) || JSON.stringify(data.output).includes(key)) {
    throw new Error('Invalid DashScope speech response.')
  }
  capture?.(data,{ amounts:audioSeconds === undefined ? {} : { audioSeconds } })
  return data.output
}

export function qwenRecognizer(id: string, name: string, model: string, authorize: Authorize): SpeechProvider {
  return { info: { id: id as SpeechProviderId, name, location: 'cloud', languages: ['auto', 'zh', 'en'] },
    async transcribe(input, signal) {
      signal.throwIfAborted()
      let seconds: number
      try { seconds = validateWave(input.audio, qwenSeconds) }
      catch { throw new SpeechTranscriptionError('invalid-audio', 'Expected a short mono PCM16 WAV recording.') }
      const started = performance.now()
      try {
        const audio = 'data:audio/wav;base64,' + Buffer.from(input.audio).toString('base64')
        const data = await request(authorize, qwenGeneration, qwenTranscription(model, audio, input.language), signal, seconds)
        if (typeof data.text !== 'string') throw new Error('Missing transcript.')
        signal.throwIfAborted()
        return { text: data.text, audioSeconds: seconds, inferenceSeconds: (performance.now() - started) / 1000 }
      } catch {
        signal.throwIfAborted()
        throw new SpeechTranscriptionError('service-error', 'DashScope transcription did not complete.')
      }
    },
  }
}

export function qwenSpeaker(id: string, name: string, model: string, authorize: Authorize): SynthesisProvider {
  const qwenVoices = voicesFor(model)
  return { info: { id: id as SynthesisProviderId, name, location: 'cloud', voices: qwenVoices,
    audio: { encoding: 'pcm-s16le', sampleRate: qwenRate }, maxCharacters: qwenCharacters },
    async *synthesize(input, signal) {
      signal.throwIfAborted()
      if (!qwenVoices.includes(input.voice) || !input.text.trim() || input.text.length > qwenCharacters) {
        throw new SpeechSynthesisError('text-rejected', 'Invalid DashScope speech input.')
      }
      try {
        const body = qwenSynthesis(model, input.text, input.voice, 'pcm')
        const data = await request(authorize, qwenSpeech, body, signal)
        if (!object(data.audio)) throw new Error('Missing speech audio.')
        const pcm = await downloadMedia(data.audio.url, signal)
        signal.throwIfAborted()
        if (!pcm.length || pcm.length % 2 || /^(RIFF|ID3|OggS)/.test(pcm.toString('ascii', 0, 4))) {
          throw new Error('Expected PCM16 audio.')
        }
        yield pcm
      } catch {
        signal.throwIfAborted()
        throw new SpeechSynthesisError('service-error', 'DashScope speech did not complete.')
      }
    },
  }
}
