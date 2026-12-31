import { randomUUID } from 'node:crypto'
import { SpeechTranscriptionError } from '@deepseek-ai/dsh-experimental-speech-to-text'
import type { SpeechProvider, SpeechProviderId } from '@deepseek-ai/dsh-experimental-speech-to-text/types'
import { validateWave } from '@deepseek-ai/dsh-experimental-speech-to-text/wave'
import { boundedJSON, object } from './http.ts'

export const transcriptionLimit = 25 * 1024 * 1024
const supportedModels = new Set(['gpt-transcribe', 'gpt-4o-transcribe', 'gpt-4o-mini-transcribe', 'whisper-1'])

export function openAIRecognizer(model: string, key: () => Promise<string>, enabled: () => boolean,
  request: typeof fetch = fetch, identity?: { id: string; name: string; capture?: ()=>import('../media/meter.ts').Capture }): SpeechProvider {
  if (!supportedModels.has(model)) throw new Error('Unsupported OpenAI transcription model.')
  return {
    info: { id: (identity?.id ?? 'openvulcan/openai/transcribe/' + model) as SpeechProviderId, name: identity?.name ?? 'OpenAI · ' + model,
      location: 'cloud', languages: ['auto', 'zh', 'en', 'ja', 'ko', 'fr', 'de', 'es'] },
    async transcribe(input, signal) {
      signal.throwIfAborted()
      if (!enabled()) throw new SpeechTranscriptionError('service-unavailable', 'OpenAI transcription is disabled.')
      let seconds: number
      try {
        if (input.audio.byteLength > transcriptionLimit) throw new Error('Audio upload is too large.')
        seconds = validateWave(input.audio, transcriptionLimit / 32000)
      } catch {
        throw new SpeechTranscriptionError('invalid-audio', 'Expected a bounded mono PCM16 WAV recording.')
      }
      const secret = await key().catch(() => { throw new SpeechTranscriptionError('sign-in-required', 'OpenAI API key is unavailable.') })
      signal.throwIfAborted()
      if (!enabled()) throw new SpeechTranscriptionError('service-unavailable', 'OpenAI transcription is disabled.')
      const boundary = 'openvulcan-speech-' + randomUUID()
      const fields: [string, string][] = [['model', model]]
      if (input.language !== 'auto') fields.push([model === 'gpt-transcribe' ? 'languages[]' : 'language', input.language])
      if (fields.some(([, value]) => /[\r\n]/.test(value))) throw new SpeechTranscriptionError('invalid-audio', 'Invalid transcription language.')
      // Encode bytes directly so cancelling before upload cannot leave a FormData pump running.
      // 直接编码字节，避免上传前取消时 FormData 泵仍在后台运行。
      const body = Buffer.concat([
        ...fields.map(([name, value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`)),
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="recording.wav"\r\nContent-Type: audio/wav\r\n\r\n`),
        input.audio, Buffer.from(`\r\n--${boundary}--\r\n`),
      ])
      const started = performance.now()
      try {
        const response = await request('https://api.openai.com/v1/audio/transcriptions', {
          method: 'POST', body, headers: { Authorization: 'Bearer ' + secret,
            'Content-Type': 'multipart/form-data; boundary=' + boundary, Accept: 'application/json' },
          signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]), redirect: 'error',
        })
        if (!response.ok) {
          await response.body?.cancel()
          throw new SpeechTranscriptionError(response.status === 401 ? 'api-key-invalid'
            : response.status === 429 ? 'rate-limited' : 'service-error', 'OpenAI transcription request was rejected.')
        }
        const data = await boundedJSON(response)
        if (!object(data) || typeof data.text !== 'string') throw new Error('Invalid transcription response.')
        signal.throwIfAborted()
        identity?.capture?.()(data,{ amounts:{ audioSeconds:seconds } })
        return { text: data.text, audioSeconds: seconds, inferenceSeconds: (performance.now() - started) / 1000 }
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof SpeechTranscriptionError) throw error
        throw new SpeechTranscriptionError(error instanceof DOMException && error.name === 'TimeoutError' ? 'timeout' : 'service-error',
          'OpenAI transcription did not complete.')
      }
    },
  }
}
