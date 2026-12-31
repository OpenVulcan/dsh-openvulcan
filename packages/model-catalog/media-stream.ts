import type { MediaProvider } from '../media/catalog.ts'

export const mediaSteps = ['mediaLoadCatalog', 'mediaLoadAccounts', 'mediaLoadModels', 'mediaLoadLocal'] as const
export type MediaStep = typeof mediaSteps[number]
export type MediaProgress = (step: MediaStep) => void
type Frame = { step: MediaStep } | { providers: MediaProvider[] } | { failed: true }
const mime = 'application/x-ndjson'

// Only phase identifiers and the public directory cross the client boundary.
// 只向客户端发送阶段标识和公开目录，不转发凭据及服务端错误详情。
export function mediaStream(load: (progress: MediaProgress) => Promise<MediaProvider[]>) {
  const encoder = new TextEncoder()
  let cancelled = false
  return new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (frame: Frame) => {
        if (!cancelled) controller.enqueue(encoder.encode(JSON.stringify(frame) + '\n'))
      }
      void load(step => send({ step })).then(providers => send({ providers }), () => send({ failed: true }))
        .finally(() => { if (!cancelled) controller.close() })
    },
    cancel() { cancelled = true },
  }), { headers: { 'Content-Type': mime + '; charset=utf-8', 'Cache-Control': 'no-store, no-transform',
    'X-Content-Type-Options': 'nosniff' } })
}

export async function readMediaStream(response: Response, progress: MediaProgress): Promise<MediaProvider[]> {
  if (!response.ok) throw new Error('Media directory unavailable.')
  if (response.headers.get('content-type')?.split(';')[0] !== mime) {
    const providers = await response.json()
    if (Array.isArray(providers)) return providers
    throw new Error('Invalid media directory.')
  }
  if (!response.body) throw new Error('Missing media directory stream.')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) throw new Error('Incomplete media directory stream.')
      pending += value
      let end: number
      while ((end = pending.indexOf('\n')) !== -1) {
        const frame: Frame = JSON.parse(pending.slice(0, end))
        pending = pending.slice(end + 1)
        if ('providers' in frame && Array.isArray(frame.providers)) return frame.providers
        if (!('step' in frame) || !mediaSteps.includes(frame.step)) throw new Error('Media directory unavailable.')
        progress(frame.step)
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}
