import { watch, type FSWatcher } from 'node:fs'
import { lstat, opendir } from 'node:fs/promises'
import { join, sep, relative } from 'node:path'
import type { Metadata } from './repository.ts'

export type Kind = 'files' | 'index' | 'refs' | 'head' | 'upstream'
const ignored = new Set(['.git', 'node_modules', 'dist', 'target', '.next', '.cache', 'coverage'])
const nativeRecursive = process.platform === 'win32' || process.platform === 'darwin'
const maxDirectories = 512
const maxEntries = 32_768

// Watch directories so atomic file replacements do not detach the watcher.
// Keep the Git metadata watch shallow, especially around objects and logs.
// 目录级订阅可跨原子替换存活。Git 目录只展开 refs，避免遍历对象库。
export function watchCheckout(
  info: Metadata,
  notify: (kind: Kind, path?: string, renamed?: boolean) => void,
  failed: () => void,
) {
  let stopped = false
  const handles = new Map<string, FSWatcher>()
  const refs = join(info.commonDir, 'refs')
  const skip = (path: string) => path.split(sep).some((name) => ignored.has(name))
  function attach(dir: string, recursive: boolean, onEvent: (path: string, renamed: boolean) => void) {
    if (stopped || handles.has(dir)) return false
    try {
      const handle = watch(dir, { persistent: false, recursive }, (event, path) => {
        if (!stopped) onEvent(path ?? '', event === 'rename')
      })
      handles.set(dir, handle)
      handle.on('error', () => {
        if (!stopped) {
          handle.close()
          handles.delete(dir)
          failed()
        }
      })
      return true
    } catch {
      failed()
      return false
    }
  }
  // A recursive Node watcher on Linux installs a handle for every entry.
  // Traverse directories only, without following links, and cap initial IO.
  // Linux 限制监听数与初次读取量，忽略符号链接，不给每个文件建监听。
  let remaining = maxEntries
  async function tree(dir: string, kind: 'files' | 'refs') {
    if (stopped || handles.has(dir)) return
    if (handles.size >= maxDirectories || remaining <= 0) {
      failed()
      return
    }
    const ok = attach(dir, nativeRecursive, (name, renamed) => {
      if (kind === 'files' ? skip(name) : name.endsWith('.lock')) return
      const path = name && kind === 'files' ? relative(info.root, join(dir, name)).split(sep).join('/') : undefined
      notify(kind, path, renamed)
      if (!nativeRecursive && renamed && name) {
        const path = join(dir, name)
        void lstat(path).then(
          (stat) => {
            if (stat.isDirectory()) void tree(path, kind)
          },
          () => {
            const handle = handles.get(path)
            if (handle) {
              handle.close()
              handles.delete(path)
            }
          },
        )
      }
    })
    if (!ok || nativeRecursive) return
    try {
      const children: string[] = []
      for await (const entry of await opendir(dir)) {
        if (stopped) return
        if (--remaining <= 0) {
          failed()
          return
        }
        if (entry.isDirectory() && (kind === 'refs' || !skip(entry.name))) children.push(join(dir, entry.name))
      }
      for (const path of children) {
        if (stopped) return
        await tree(path, kind)
      }
    } catch {
      if (!stopped) failed()
    }
  }
  for (const dir of new Set([info.gitDir, info.commonDir])) {
    attach(dir, false, (name) => {
      if (dir === info.gitDir && name === 'index') notify('index')
      if (!name || name === 'HEAD' || name === 'config' || name === 'config.worktree' || name === 'packed-refs')
        notify('head')
      if (name === 'refs') {
        notify('refs')
        void tree(refs, 'refs')
      }
    })
  }
  void tree(refs, 'refs')
  void tree(info.root, 'files')
  return () => {
    stopped = true
    for (const handle of handles.values()) handle.close()
    handles.clear()
  }
}
