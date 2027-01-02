import { covers, fitsCommand, touches } from './paths.ts'
import type { ChangeTotals } from './contracts.ts'
import { lstat, open, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'

export type LineCount = { path: string; additions: number; deletions: number; binary: boolean }
export type LineSummary = {
  local: { base: string; files: LineCount[] }
  limited: boolean
  untracked?: Untracked
  baseCommit?: string | null
  renames?: [string, string][]
}
export function lineTotals({ local, untracked, limited }: LineSummary): ChangeTotals {
  let additions = 0,
    deletions = 0
  let count = 0
  for (const group of [local.files, untracked?.files ?? []])
    for (const file of group) {
      additions += file.additions
      deletions += file.deletions
      count++
    }
  return { base: local.base, count, additions, deletions, limited }
}
// Git suppresses rename detection if only one side of a move is selected.
// Include both endpoints to make scoped numstat agree with a complete read.
// Git 单独查询重命名的一端会按增删文件统计，增量读取时同时包含两端。
export function renamePairs(stdout: string) {
  const rows = stdout.split('\0'),
    pairs: [string, string][] = []
  for (let i = 0; i < rows.length; i++) {
    if (/^(?:-|\d+)\t(?:-|\d+)\t$/.test(rows[i]!) && rows[i + 1] && rows[i + 2]) {
      pairs.push([rows[i + 1]!, rows[i + 2]!])
      i += 2
    }
  }
  return pairs
}
export function expandRenames(paths: string[], pairs: [string, string][]) {
  const expanded = new Set(paths)
  for (const [from, to] of pairs)
    if (touches(paths, from) || touches(paths, to)) {
      expanded.add(from)
      expanded.add(to)
    }
  const result = [...expanded]
  return fitsCommand(result) ? result : undefined
}
const newFileLimit = 100
const newFileBytes = 2 * 1024 * 1024
type Untracked = { files: LineCount[]; skipped: string[]; overflow: boolean; limited: boolean }
type Known = { signature: string; count: LineCount }

// The native review reads full patches. For its badge keep only counts and
// bound the total new content inspected in a batch, even for thousands of files.
// 原生审查页按需读取补丁。环境行只缓存行数，单批新文件共用读取预算。
export class NewFileCounts {
  private known = new Map<string, Known>()
  async read(
    root: string,
    listing: string,
    decode: (bytes: Uint8Array) => string | undefined,
    signal: AbortSignal,
    paths?: string[],
    previous?: Untracked,
  ): Promise<Untracked> {
    signal.throwIfAborted()
    if (listing) root = await realpath(root)
    const next = new Map<string, Known>()
    if (paths) for (const [path, value] of this.known) if (!covers(paths, path)) next.set(path, value)
    let remaining = newFileBytes
    const files = paths && previous ? previous.files.filter((file) => !covers(paths, file.path)) : []
    const skipped = paths && previous ? previous.skipped.filter((path) => !covers(paths, path)) : []
    let overflow = !!(paths && previous?.overflow)
    const retained = new Set([...files.map((file) => file.path), ...skipped])
    for (let start = 0, count = retained.size; start < listing.length;) {
      signal.throwIfAborted()
      const end = listing.indexOf('\0', start)
      if (end < 0) {
        overflow = true
        break
      }
      const path = listing.slice(start, end)
      start = end + 1
      if (!path || path.endsWith('/')) continue
      if (++count > newFileLimit) {
        overflow = true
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
          skipped.push(path)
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
        skipped.push(path)
      }
    }
    while (next.size > newFileLimit) next.delete(next.keys().next().value!)
    this.known = next
    return { files, skipped, overflow, limited: overflow || skipped.length > 0 }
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
