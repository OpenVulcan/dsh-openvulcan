export const metadataBytes = 512 * 1024

// Bound provider metadata before parsing, including chunked responses.
// 在解析前限制响应大小，覆盖无 Content-Length 的分块响应。
export async function boundedJSON(response: Response, limit = metadataBytes): Promise<unknown> {
  if (!response.body) throw new Error('Missing provider response body.')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      const item = await reader.read()
      if (item.done) return JSON.parse(Buffer.concat(chunks, length).toString('utf8'))
      length += item.value.byteLength
      if (length > limit) throw new Error('Provider response exceeds its size limit.')
      chunks.push(item.value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

export function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
