import type { Catalog, Resource, Origin } from './contracts.ts'

export const progressType = 'application/x-ndjson'
export type InstallProgress =
  | { phase: 'switch'; resource: Resource; from: Origin; to: Origin }
  | { phase: 'prepare'; resource: Resource; source: Origin }
  | { phase: 'resolve' | 'copy' | 'verify' | 'extract' | 'validate' | 'publish' | 'refresh' }
  | { phase: 'download'; receivedBytes: number; totalBytes: number | null }

type Notify = (event: InstallProgress) => void
type Failure = { error: string; missingMirror: boolean }
type Message = { progress: InstallProgress } | { result: Catalog } | Failure

// Keep progress and the final catalog on the same request, even for concurrent DSH clients.
// 进度和最终目录共用同一个请求，多个 DSH 客户端之间不会串台。
export function installResponse(parent: AbortSignal, run: (signal: AbortSignal, notify: Notify) => Promise<Catalog>,
  failure: (error: unknown) => Failure) {
  const cancel = new AbortController()
  const signal = AbortSignal.any([parent, cancel.signal])
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (message: Message) => {
        if (!cancel.signal.aborted) controller.enqueue(encoder.encode(JSON.stringify(message) + '\n'))
      }
      // Coalesce network chunks, but send phase transitions and the final byte count immediately.
      // 合并频繁的分块通知，阶段变化和下载完成立即发出。
      let last = -Infinity
      let timer: ReturnType<typeof setTimeout> | undefined
      let pending: InstallProgress | undefined
      const flush = () => {
        clearTimeout(timer)
        timer = undefined
        if (!pending) return
        last = performance.now()
        send({ progress: pending })
        pending = undefined
      }
      const notify: Notify = event => {
        if (event.phase !== 'download') {
          flush()
          if (event.phase === 'switch') {
            const { phase, resource, from, to } = event
            send({ progress: { phase, resource, from, to } })
          } else if (event.phase === 'prepare') {
            const { phase, resource, source } = event
            send({ progress: { phase, resource, source } })
          } else send({ progress: { phase: event.phase } })
          return
        }
        const { receivedBytes, totalBytes } = event
        pending = { phase: 'download', receivedBytes, totalBytes }
        const delay = 100 - (performance.now() - last)
        if (delay <= 0 || receivedBytes === totalBytes) flush()
        else timer ??= setTimeout(flush, delay)
      }
      void run(signal, notify).then(result => { flush(); send({ result }) }, error => { flush(); send(failure(error)) }).finally(() => {
        clearTimeout(timer)
        if (!cancel.signal.aborted) controller.close()
      })
    },
    cancel(reason) { cancel.abort(reason) },
  })
  return new Response(body, { headers: {
    'Content-Type': progressType + '; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Content-Type-Options': 'nosniff',
  } })
}

// A finished download is not a committed installation. Require the terminal catalog or error.
// 下载结束后仍需校验和写入，只有收到最终目录或错误才能结束操作。
export async function readSkillResponse(response: Response, notify: Notify): Promise<Catalog | Failure> {
  if (response.headers.get('content-type')?.split(';')[0] !== progressType) return response.json()
  if (!response.body) throw new Error('Missing skill installation response.')
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) throw new Error('Skill installation response ended before the result.')
      const lines = (buffer + value).split('\n')
      buffer = lines.pop()!
      for (const line of lines) {
        const message: Message = JSON.parse(line)
        if ('result' in message) return message.result
        if ('error' in message) return message
        notify(message.progress)
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
