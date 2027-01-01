import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export type LineCount = { path: string; additions: number; deletions: number; binary: boolean }
export type LineSummary = { local: { base: string; files: LineCount[] }; limited: boolean }
const newFileLimit = 100
const newFileBytes = 2 * 1024 * 1024
type Known = { signature: string; count: LineCount }

// The native review reads full patches. For its badge keep only counts and
// bound the total new content inspected in a batch, even for thousands of files.
// 原生审查页按需读取补丁。环境行只缓存行数，单批新文件共用读取预算。
export class NewFileCounts {
  private known = new Map<string, Known>()
  async read(root: string, listing: string, decode: (bytes: Uint8Array) => string | undefined, signal: AbortSignal) {
    signal.throwIfAborted()
    if (listing) root = await realpath(root)
    const next = new Map<string, Known>()
    let remaining = newFileBytes
    let limited = false
    const files: LineCount[] = []
    for (let start = 0, count = 0; start < listing.length;) {
      signal.throwIfAborted()
      const end = listing.indexOf('\0', start)
      if (end < 0) {
        limited = true
        break
      }
      const path = listing.slice(start, end)
      start = end + 1
      if (!path || path.endsWith('/')) continue
      if (++count > newFileLimit) {
        limited = true
        break
      }
      try {
        const name = resolve(root, path)
        const rel = relative(root, name)
        if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw Error('outside-root')
        const stat = await lstat(name, { bigint: true })
        if (!stat.isFile() || relative(name, await realpath(name)) !== '') throw Error('not-regular')
        const signature = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':')
        const cached = this.known.get(path)
        if (cached?.signature === signature) {
          next.set(path, cached)
          files.push(cached.count)
          continue
        }
        if (stat.size > remaining) {
          // Match DSH's oversized-file placeholder without caching a synthetic line count.
          // 超限文件保留在文件数中，下一批可重新统计行数。
          files.push({ path, additions: 0, deletions: 0, binary: false })
          limited = true
          continue
        }
        const bytes = Buffer.alloc(Number(stat.size))
        remaining -= bytes.length
        const file = await open(name, 'r')
        try {
          const current = await file.stat({ bigint: true })
          if (current.dev !== stat.dev || current.ino !== stat.ino || current.size !== stat.size || !current.isFile())
            throw Error('file-changed')
          let offset = 0
          while (offset < bytes.length) {
            signal.throwIfAborted()
            const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
            if (!bytesRead) throw Error('file-changed')
            offset += bytesRead
          }
        } finally {
          await file.close()
        }
        const text = decode(bytes)
        let additions = 0
        if (text) {
          for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) additions++
          if (!text.endsWith('\n')) additions++
        }
        const result = { path, additions, deletions: 0, binary: text === undefined }
        next.set(path, { signature, count: result })
        files.push(result)
      } catch {
        signal.throwIfAborted()
        limited = true
      }
    }
    this.known = next
    return { files, limited }
  }
}

export class LineSummaries {
  private pending?: { key: string; value: Promise<LineSummary> }
  private files = new NewFileCounts()
  read(key: string, load: (files: NewFileCounts) => Promise<LineSummary>) {
    if (this.pending?.key === key) return this.pending.value
    // A new revision never competes with a previous slow numstat.
    // 慢查询期间下一版复用队列，避免并发遍历同一工作树。
    const value = (this.pending?.value.catch(() => {}) ?? Promise.resolve()).then(() => load(this.files))
    this.pending = { key, value }
    value.catch(() => {
      if (this.pending?.value === value) this.pending = undefined
    })
    return value
  }
}
