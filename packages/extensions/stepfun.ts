import { stepSpeechUnits } from '../media/stepfun.ts'
import { SpeechTranscriptionError } from '@deepseek-ai/dsh-experimental-speech-to-text'
import type { SpeechProvider, SpeechProviderId } from '@deepseek-ai/dsh-experimental-speech-to-text/types'
import { validateWave } from '@deepseek-ai/dsh-experimental-speech-to-text/wave'
import { SpeechSynthesisError } from '@deepseek-ai/dsh-text-to-speech'
import type { SynthesisProvider, SynthesisProviderId } from '@deepseek-ai/dsh-text-to-speech/types'
import { boundedBody, resourceLimit } from '../media/minimax.ts'
import { stepRate, stepCharacters, stepVoices, asrPath, synthesis, transcription, transcript } from '../media/stepfun.ts'
import { boundedJSON, object } from './http.ts'
import { transcriptionLimit } from './openai.ts'

type Authorize = () => Promise<{ base: string; key: string; capture?: import('../media/meter.ts').Capture }>
async function request(authorize: Authorize, path: string, input: object, signal: AbortSignal) {
  const { base, key, capture } = await authorize()
  signal.throwIfAborted()
  const headers: Record<string, string> = { Authorization: 'Bearer ' + key }
  if (!(input instanceof FormData)) headers['Content-Type'] = 'application/json'
  if (path === asrPath) headers.Accept = 'text/event-stream'
  const response = await fetch(base + path, { method: 'POST', headers, redirect: 'error',
    body: input instanceof FormData ? input : JSON.stringify(input),
    signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error('StepAudio request rejected.')
  }
  return { response, key, capture }
}

export function stepSpeaker(id: string, name: string, model: string, authorize: Authorize): SynthesisProvider {
  const voices = stepVoices(model)
  return { info: { id: id as SynthesisProviderId, name, location: 'cloud', voices,
    audio: { encoding: 'pcm-s16le', sampleRate: stepRate }, maxCharacters: stepCharacters },
    async *synthesize(input, signal) {
      signal.throwIfAborted()
      if (!voices.includes(input.voice) || !input.text.trim() || input.text.length > stepCharacters) {
        throw new SpeechSynthesisError('text-rejected', 'Invalid StepAudio speech input.')
      }
      try {
        const { path, body } = synthesis(model, input.text, input.voice, 'pcm')
        const { response, capture } = await request(authorize, path, body, signal)
        const type = response.headers.get('content-type')?.split(';')[0]?.trim()
        if (type !== 'application/octet-stream' && !type?.startsWith('audio/')) {
          await response.body?.cancel()
          throw new Error('Invalid StepAudio content type.')
        }
        const data = await boundedBody(response, resourceLimit)
        capture?.(undefined,{ amounts:stepSpeechUnits(model,input.text) })
        signal.throwIfAborted()
        if (!data.length || data.length % 2 || ['RIFF', 'ID3'].some(s => data.toString('ascii', 0, s.length) === s)) {
          throw new Error('Expected PCM16 audio.')
        }
        yield data
      } catch {
        signal.throwIfAborted()
        throw new SpeechSynthesisError('service-error', 'StepAudio speech did not complete.')
      }
    },
  }
}

export function stepRecognizer(id: string, name: string, model: string, authorize: Authorize): SpeechProvider {
  return { info: { id: id as SpeechProviderId, name, location: 'cloud', languages: model === 'step-asr' ? ['auto'] : ['auto', 'zh', 'en'] },
    async transcribe(input, signal) {
      signal.throwIfAborted()
      let seconds: number
      try {
        if (input.audio.byteLength > transcriptionLimit) throw new Error('Audio upload too large.')
        seconds = validateWave(input.audio, transcriptionLimit / 32000)
      } catch {
        throw new SpeechTranscriptionError('invalid-audio', 'Expected a bounded mono PCM16 WAV recording.')
      }
      const started = performance.now()
      try {
        const legacy = model === 'step-asr'
        const body = legacy ? new FormData() : transcription(model, Buffer.from(input.audio).toString('base64'), input.language)
        if (body instanceof FormData) {
          body.append('file', new Blob([new Uint8Array(input.audio)], { type: 'audio/wav' }), 'recording.wav')
          body.append('model', model)
          body.append('response_format', 'json')
        }
        const { response, key, capture } = await request(authorize, legacy ? 'audio/transcriptions' : asrPath, body, signal)
        const data = legacy ? await boundedJSON(response) : await transcript(response)
        if (!object(data) || typeof data.text !== 'string' || data.text.includes(key)) throw new Error('Invalid transcript.')
        signal.throwIfAborted()
        capture?.(data,{ amounts:{ audioSeconds:seconds } })
        return { text: data.text, audioSeconds: seconds, inferenceSeconds: (performance.now() - started) / 1000 }
      } catch {
        signal.throwIfAborted()
        throw new SpeechTranscriptionError('service-error', 'StepAudio transcription did not complete.')
      }
    },
  }
}
