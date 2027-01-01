import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { syncDefaults, fetchRange, refreshRange, type SyncOptions } from './contracts.ts'

function checked(input: SyncOptions): SyncOptions {
  const valid = (n: number, { min, max }: typeof refreshRange) => Number.isSafeInteger(n) && n >= min && n <= max
  if (
    !input ||
    !valid(input.refreshSeconds, refreshRange) ||
    !valid(input.fetchMinutes, fetchRange) ||
    typeof input.autoFetch !== 'boolean'
  )
    throw Error('invalid-interval')
  const { refreshSeconds, autoFetch, fetchMinutes } = input
  return { refreshSeconds, autoFetch, fetchMinutes }
}

export class GitPreferences {
  private path: string
  private loaded?: Promise<void>
  private saving = false
  private failed = false
  current = syncDefaults
  constructor(
    profile: string,
    private changed: () => void,
  ) {
    this.path = join(profile, 'openvulcan-git.json')
  }
  async read() {
    this.loaded ??= readFile(this.path, 'utf8')
      .then((text) => {
        this.current = checked(JSON.parse(text))
      })
      .catch((e) => {
        // A broken preference file must not accidentally enable network access.
        // 配置损坏时保持离线，等待用户重新保存。
        if (e.code !== 'ENOENT') {
          this.current = { ...syncDefaults, autoFetch: false }
          this.failed = true
        }
      })
    await this.loaded
    return { options: this.current, invalid: this.failed }
  }
  async save(input: SyncOptions) {
    const next = checked(input)
    await this.read()
    if (this.saving) throw Error('busy')
    this.saving = true
    try {
      await writeFileAtomic(this.path, JSON.stringify(next, null, 2) + '\n', { mode: 0o600, dirMode: 0o700 })
      this.current = next
      this.failed = false
      this.changed()
      return { options: next, invalid: false }
    } finally {
      this.saving = false
    }
  }
}
