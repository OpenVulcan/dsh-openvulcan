import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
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
async function atomic(file: string, value: unknown) {
  const temp = file + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
    await rename(temp, file)
  } finally { await rm(temp, { force: true }) }
}
function validKey(key: string) {
  if (typeof key !== 'string' || key.length > 2048) return false
  const pair = JSON.parse(key)
  return Array.isArray(pair) && pair.length === 2 && pair.every(v => typeof v === 'string') && key === JSON.stringify(pair)
}
export class PriceStore {
  private file: string
  private rules: string
  private checkedAt = 0
  private stale = false
  private pending?: Promise<void>
  private writing = false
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
    const saved: { revision: string; choices: Choices } = await load(this.rules) ?? { revision: '', choices: {} }
    if (typeof saved.revision !== 'string' || !saved.choices || typeof saved.choices !== 'object' ||
      Array.isArray(saved.choices) || !Object.entries(saved.choices).every(([key, choice]) => validKey(key) && validChoice(choice))) {
      throw new Error('Invalid usage price settings.')
    }
    return { ...this.snapshot, stale: this.stale, choices: saved.choices, revision: saved.revision }
  }
  async set(key: string, choice: Choice | null, revision: string) {
    if (this.writing || !validKey(key) || (choice !== null && (!validChoice(choice) ||
      ('ref' in choice && !this.snapshot.prices.some(p => priceId(p) === choice.ref))))) throw new Error('Invalid price selection.')
    this.writing = true
    try {
      const current = await this.view()
      if (current.revision !== revision) throw new Error('Price settings changed.')
      if (choice === null) delete current.choices[key]
      else current.choices[key] = choice
      await atomic(this.rules, { revision: randomUUID(), choices: current.choices })
    } finally { this.writing = false }
  }
}
