export const inputLimit = 16 * 1024 ** 2

export function matchesMp4(data: Buffer) {
  return data.toString('latin1', 4, 8) === 'ftyp'
}

export function matchesAudio(data: Buffer, format: 'wav' | 'mp3') {
  if (format === 'mp3') return data.toString('latin1', 0, 3) === 'ID3' || (data[0] === 255 && (data[1]! & 224) === 224)
  return data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WAVE'
}
