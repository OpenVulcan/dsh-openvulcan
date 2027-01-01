import { afterCompression, hostPressure, type CompressionSample } from '../../../core/thresholds.ts'

// Both the composer and the request builder use the same units and limits.
export const chatOutput = 8192
export const fixedInputBytes = 128_000
export const historyPageTokens = 3200
export const searchPageSize = 24
export function chatWindow(window: number, selected: number, sample?: CompressionSample) {
  const output = Math.min(chatOutput, Math.floor(window / 4))
  const automatic = Math.floor(Math.max(hostPressure(window), window * .75))
  const safe = window - output
  return { output, automatic, safe, threshold: Math.min(selected || afterCompression(automatic, window, sample), safe) }
}

export function speakerSession(room: string, bot: string) {
  return 'ovbot-' + room + '-' + bot
}
