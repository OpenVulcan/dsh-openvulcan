// Bound both the ledger and the command line. Unknown or structural changes
// invalidate every consumer, including one that missed several notifications.
// 限制事件记录和命令行长度。结构变化或路径缺失时，落后多个版本的消费者也会全量核对。
export const maxPaths = 128
const maxChars = 8192
export const reconcileMs = 10 * 60_000
export class PathJournal {
  private paths = new Map<string, number>()
  private floor = 0
  record(revision: number, path?: string) {
    if (
      !path ||
      /(^|\/)\.git(ignore|attributes|modules)$/.test(path) ||
      path.includes('\ufffd') ||
      path.startsWith('/') ||
      path.split('/').some((p) => p === '..' || p === '.' || !p) ||
      path.length > maxChars
    ) {
      this.invalidate(revision)
      return
    }
    if (revision <= this.floor) return
    this.paths.delete(path)
    this.paths.set(path, revision)
    if (this.paths.size > maxPaths) {
      const [first, at] = this.paths.entries().next().value!
      this.floor = at
      this.paths.delete(first)
    }
  }
  invalidate(revision: number) {
    this.paths.clear()
    this.floor = revision
  }
  since(revision: number, through: number) {
    if (revision < this.floor || revision > through) return
    const selected: string[] = []
    for (const [path, changed] of this.paths) {
      if (changed > through) return
      if (changed <= revision) continue
      selected.push(path)
    }
    return selected.length && fitsCommand(selected) ? selected : undefined
  }
}

export function fitsCommand(paths: readonly string[]) {
  return paths.length <= maxPaths && paths.reduce((sum, path) => sum + path.length, 0) <= maxChars
}
// A child pathspec never returns a deleted parent. Keep that porcelain row
// until the parent itself is covered by a refresh.
// 子路径查询不会返回已删除的同名父文件，只有刷新覆盖父路径时才能替换该记录。
export function covers(paths: readonly string[], file: string) {
  return paths.some((p) => file === p || file.startsWith(p + '/'))
}
export function touches(paths: readonly string[], file: string) {
  return paths.some((p) => file === p || file.startsWith(p + '/') || p.startsWith(file + '/'))
}
export const literalPaths = (paths: readonly string[]) => paths.map((p) => ':(literal)' + p)
