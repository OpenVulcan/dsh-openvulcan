import { object } from '../provider-chatgpt/protocol.ts'

export async function deviceResponse(res: Response) {
  const invalid = () => new Error('Invalid device authorization response.')
  if (!res.ok || !res.body) { await res.body?.cancel(); throw invalid() }
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = res.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if ((size += value.byteLength) > 65536) throw invalid()
      chunks.push(value)
    }
  } finally { await reader.cancel() }
  const data: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!object(data)) throw invalid()
  return data
}
