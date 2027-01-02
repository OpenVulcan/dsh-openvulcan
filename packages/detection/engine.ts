import { Worker } from 'node:worker_threads'
import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { needsImage, type Answer, type BankStage, type Challenge, type Preferences, type Prediction } from './contracts.ts'

// Share the CLI's existing file (Dubias shared/cache-dir.ts). Only its size reaches the client.
// 沿用 Dubias CLI 的缓存位置，客户端只能获知文件大小。
function cacheFile() {
  const root = process.env.XDG_CACHE_HOME || (process.platform === 'darwin' ? join(homedir(), 'Library/Caches')
    : process.platform === 'win32' ? process.env.LOCALAPPDATA || join(homedir(), 'AppData/Local') : join(homedir(), '.cache'))
  return join(root, 'lmfpd', 'data.bin')
}

export interface Engine {
  countNumbers(text: string): number
  cacheSize?(): Promise<number | undefined>
  load(settings: Preferences, signal: AbortSignal, report?: (stage: BankStage) => void): Promise<{ builtAt: string; questions: Challenge[] }>
  score(answers: Answer[], signal: AbortSignal): Promise<Prediction>
  release?(): void
  dispose(): void
}

// The host serializes rounds. Keep the worker alive between rounds for SDK background refreshes.
// 宿主串行执行检测，轮次之间保留工作线程供 SDK 后台刷新缓存。
export class Fingerprints implements Engine {
  private worker?: Worker
  private parse?: (text: string) => number[]
  private serial = 0
  private idle?: ReturnType<typeof setTimeout>
  private readonly cache = cacheFile()
  constructor(private readonly file: URL) {}

  async cacheSize() {
    try {
      const file = await stat(this.cache)
      return file.isFile() ? file.size : 0
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 0 : undefined
    }
  }

  dispose() {
    clearTimeout(this.idle)
    void this.worker?.terminate()
    this.worker = undefined
  }

  release() {
    if (!this.worker) return
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.dispose(), 300_000)
    this.idle.unref()
  }

  private async send<T>(request: object, signal: AbortSignal, report?: (stage: BankStage) => void) {
    signal.throwIfAborted()
    clearTimeout(this.idle)
    if (!this.worker) {
      const created = this.worker = new Worker(this.file, { execArgv: [], workerData: { cache: this.cache } })
      const forget = () => { if (this.worker === created) this.worker = undefined }
      created.on('error', forget)
      created.once('exit', forget)
    }
    const worker = this.worker
    const id = ++this.serial
    return new Promise<T>((resolve, reject) => {
      const clean = () => {
        worker.off('message', message)
        worker.off('error', failed)
        worker.off('exit', failed)
        signal.removeEventListener('abort', failed)
      }
      const failed = () => {
        clean()
        if (this.worker === worker) this.dispose()
        reject(new Error('Detection unavailable'))
      }
      const message = (event: { id: number; failed?: boolean; stage?: BankStage; value: T }) => {
        if (event.id !== id) return
        if (event.stage) { report?.(event.stage); return }
        if (event.failed) return failed()
        clean()
        resolve(event.value)
      }
      worker.once('error', failed)
      worker.once('exit', failed)
      worker.on('message', message)
      signal.addEventListener('abort', failed, { once: true })
      worker.postMessage({ id, request })
    })
  }

  countNumbers(text: string) {
    if (!this.parse) throw new Error('Detector is not loaded')
    return this.parse(text).length
  }

  async load({ count, source, mode }: Preferences, signal: AbortSignal, report?: (stage: BankStage) => void) {
    // Use the exact parser that scores the sample, including runs split across stream chunks.
    // 进度与评分共用上游解析器，分块传输的数字按完整序列计数。
    this.parse ??= (await import(new URL('./dubias.mjs', this.file).href)).parseNumbers
    return this.send<{ builtAt: string; questions: Challenge[] }>({ count, source, images: needsImage(mode) }, signal, report)
  }
  score(answers: Answer[], signal: AbortSignal) {
    return this.send<Prediction>({ answers }, signal)
  }
}
