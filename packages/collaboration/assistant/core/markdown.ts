import { createHash } from 'node:crypto'
import { lstatSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { directory, readText, writeText, type State } from './state.ts'
import { redact } from './redact.ts'
import { markdownBytes, previewCharacters } from './markdown-limits.ts'

const hash = (value: string) => createHash('sha256').update(value).digest('hex')

export const emptyProjectPage = (cwd: string) => ({ text: '', exists: false, revision: hash('new-project:' + cwd) })

// Curated pages are independent of generated summaries and their retention jobs.
// 人工维护的 Markdown 不参与自动摘要的覆盖和清理。
export function markdown(state: State, scope: string, profile: boolean, edit?: { revision: unknown; text: unknown }) {
  if (profile && scope !== 'global') throw Error('invalid_input')
  const name = profile ? 'PROFILE' : scope === 'global' ? 'GLOBAL' : 'project-' + hash(scope)
  const root = state.directory
  const exists = lstatSync(join(root,'markdown'), { throwIfNoEntry:false })
  if (exists && !exists.isDirectory()) throw Error('unsafe_directory')
  const path = join(root,'markdown',name + '.md')
  const snapshot = (value?: string) => ({
    text: value ?? '', revision: hash(name + (value == null ? ':absent' : ':present:' + value)), exists: value != null,
  })
  const current = snapshot(exists ? readText(path) : undefined)
  if (!edit) return current
  if (edit.revision !== current.revision) throw Error('conflict')
  if (typeof edit.text !== 'string' || Buffer.byteLength(edit.text) > markdownBytes || edit.text.includes('\0')) throw Error('invalid_input')
  if (!edit.text.trim()) {
    if (current.exists) unlinkSync(path)
    return snapshot()
  }
  directory(root,'markdown')
  writeText(path,edit.text)
  return snapshot(edit.text)
}

export function curated(state: State, scope: string) {
  const read = (profile: boolean) => Array.from(redact(markdown(state, scope, profile).text)).slice(0, previewCharacters).join('')
  const profile = scope === 'global' ? read(true) : ''
  const notes = read(false)
  return profile || notes ? { profile: profile || undefined, notes: notes || undefined } : undefined
}
