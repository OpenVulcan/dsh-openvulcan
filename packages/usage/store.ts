import { randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { join } from 'node:path'
import { priceId, priceSources, validChoice, type Choice, type Choices, type Snapshot } from './prices.ts'
import { checked, parseDeepSeek, parseZen } from './reference.ts'
import builtin from './prices.json' with { type: 'json' }

export const day = 86_400_000
const limit = 2 * 1024 * 1024
async function download(url: string) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000), credentials: 'omit' })
  if (!response.ok || !response.body) throw new Error('Pricing source unavailable.')
  const blocks = []
  let size = 0
  const reader = response.body.getReader()
  for (;;) {
    const { value: chunk, done } = await reader.read()
    if (done) break
    size += chunk.length
    if (size > limit) { await reader.cancel(); throw new Error('Oversized price response.') }
    blocks.push(chunk)
  }
  return Buffer.concat(blocks).toString()
}
async function load(file: string) {
  try { return JSON.parse(await readFile(file, 'utf8')) }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e }
}
function atomic(file: string, value: unknown) {
  return writeFileAtomic(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, dirMode: 0o700 })
}
function validKey(key: string) {
  if (typeof key !== 'string' || key.length > 2048) return false
  let pair
  try { pair = JSON.parse(key) } catch { return false }
  return Array.isArray(pair) && pair.length === 2 && pair.every(v => typeof v === 'string') && key === JSON.stringify(pair)
}
export class PriceConflict extends Error {}
export class InvalidSelection extends Error {}
export class PriceStore {
  private file: string
  private rules: string
  private checkedAt = 0
  private stale = false
  private pending?: Promise<void>
  snapshot = checked(builtin as Snapshot)
  constructor(private dir: string, private getPage = download) {
    this.file = join(dir, 'prices.json')
    this.rules = join(dir, 'matches.json')
  }
  async init(now = Date.now()) {
    await mkdir(this.dir, { recursive: true })
    try {
      const cache = await load(this.file)
      if (cache) {
        const data = checked(cache)
        if (data.updated <= now && data.updated >= this.snapshot.updated) this.snapshot = data
      }
      this.checkedAt = this.snapshot.updated
      if (!cache || this.snapshot.updated !== cache.updated) await atomic(this.file, this.snapshot)
    } catch { this.stale = true }
  }
  refresh(force = false, now = Date.now()) {
    if (this.pending) return this.pending
    if (!force && now >= this.checkedAt && now - this.checkedAt < day) return Promise.resolve()
    this.checkedAt = now
    this.pending = this.sync(now).finally(() => { this.pending = undefined })
    return this.pending
  }
  private async sync(now: number) {
    try {
      const [zen, deep] = await Promise.all([this.getPage(priceSources.zen), this.getPage(priceSources.deepseek)])
      const next = checked({ updated: now, prices: [...parseZen(zen), ...parseDeepSeek(deep)] })
      await atomic(this.file, next)
      this.snapshot = next
      this.stale = false
    } catch { this.stale = true }
  }
  async view() {
    const empty = { revision: '', choices: {} as Choices }
    let saved: typeof empty | undefined
    try { saved = await load(this.rules) }
    catch { return { ...this.snapshot, stale: this.stale, ...empty, invalidMatches: true } }
    if (saved === undefined) saved = empty
    const valid = !!saved && typeof saved.revision === 'string' && !('version' in saved) && !!saved.choices && typeof saved.choices === 'object' &&
      !Array.isArray(saved.choices) && Object.entries(saved.choices).every(([key, choice]) => validKey(key) && validChoice(choice))
    return { ...this.snapshot, stale: this.stale, ...(valid ? { choices: saved.choices, revision: saved.revision } : empty), invalidMatches: !valid }
  }
  async set(key: string, choice: Choice | null, revision: string) {
    if (typeof revision !== 'string' || !validKey(key) || (choice !== null && (!validChoice(choice) ||
      ('ref' in choice && !this.snapshot.prices.some(p => priceId(p) === choice.ref))))) throw new InvalidSelection()
    return withFileLock(this.rules, async () => {
      const current = await this.view()
      if (current.invalidMatches) throw new Error('Invalid usage price settings.')
      if (current.revision !== revision) throw new PriceConflict('Price settings changed.')
      if (choice === null) delete current.choices[key]
      else current.choices[key] = choice
      current.revision = randomUUID()
      await atomic(this.rules, { revision: current.revision, choices: current.choices })
      return current
    })
  }
}
