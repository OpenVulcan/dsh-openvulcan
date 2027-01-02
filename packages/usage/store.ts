import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { join } from 'node:path'
import { priceId, validChoice, type Choice, type Choices, type Snapshot, type Pricing } from './prices.ts'
import { compare, npmVersion } from '../model-catalog/runtime.ts'
import { pricePackage, priceLimit, verifyPrices, verifyMedia, type SignedMedia, type SignedPrices } from '../model-catalog/pricing.ts'
import { readFileSync } from 'node:fs'
import companion from './media-prices.json' with { type: 'json' }
import builtin from './prices.json' with { type: 'json' }

// Pin just the key at build time. Source-level tests use the same checked-in key.
// 构建时只内联公钥，源码测试读取同一份公钥文件。
declare const __OPENVULCAN_PRICING_KEY__: string
const publicKey = typeof __OPENVULCAN_PRICING_KEY__ === 'undefined'
  ? readFileSync(new URL('../model-catalog/release.pub', import.meta.url), 'utf8') : __OPENVULCAN_PRICING_KEY__
export const day = 86_400_000
const limit = priceLimit * 4
const registry = 'https://registry.npmjs.org/' + pricePackage.replace('/','%2f') + '/latest'

export function snapshotOf(signed: SignedPrices, secondary: SignedMedia): Snapshot & { version: string } {
  const { prices, updated, version } = verifyPrices(signed, publicKey)
  const media = verifyMedia(secondary, publicKey)
  if (media.version !== version || media.updated !== updated) throw new Error('Mismatched price catalogs.')
  return { version, updated, prices, media: media.media }
}
async function download(url: string, lifetime: AbortSignal) {
  const signal = AbortSignal.any([lifetime, AbortSignal.timeout(15000)])
  const response = await fetch(url, { redirect: 'error', signal, credentials: 'omit' })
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
  private lifetime = new AbortController()
  private last?: { prices: Pricing['prices']; media: Pricing['media']; key: string; hash: string }
  private file: string
  private rules: string
  private checkedAt = 0
  private stale = false
  private pending?: Promise<void>
  snapshot = snapshotOf(builtin as SignedPrices, companion as SignedMedia)
  constructor(private dir: string, private getPage = download) {
    this.file = join(dir, 'official-prices.json')
    this.rules = join(dir, 'matches.json')
  }
  // Signed lists are replaced together. Local matches can be edited outside DSH.
  // 签名目录整批替换。本地匹配可在 DSH 外修改，不能只比较修订号。
  priceVersion(pricing: Pricing) {
    const { prices, media, ...fields } = pricing
    const key = JSON.stringify(fields)
    const last = this.last
    if (last && last.prices === prices && last.media === media && last.key === key) return last.hash
    const hash = createHash('sha256').update(JSON.stringify(pricing)).digest('base64url')
    this.last = { prices, media, key, hash }
    return hash
  }
  dispose() {
    this.lifetime.abort()
    this.last = undefined
  }
  async init(now = Date.now()) {
    await mkdir(this.dir, { recursive: true })
    try {
      const cache = await load(this.file)
      this.checkedAt = this.snapshot.updated
      if (cache) {
        const data = snapshotOf(cache.signed,cache.secondary)
        if (compare(data.version,this.snapshot.version) >= 0 && data.updated <= now) {
          this.snapshot = data
          if (Number.isSafeInteger(cache.checkedAt) && cache.checkedAt <= now) this.checkedAt = cache.checkedAt
        }
      }
    } catch { this.stale = true }
  }
  refresh(force = false, now = Date.now()) {
    if (this.lifetime.signal.aborted) return Promise.resolve()
    if (this.pending) return this.pending
    if (!force && now >= this.checkedAt && now - this.checkedAt < day) return Promise.resolve()
    this.checkedAt = now
    this.pending = this.sync(now).finally(() => { this.pending = undefined })
    return this.pending
  }
  private async sync(now: number) {
    const { signal } = this.lifetime
    try {
      const page = await this.getPage(registry, signal)
      if (signal.aborted) return
      const metadata = JSON.parse(page)
      if (metadata.name !== pricePackage || typeof metadata.openvulcanPrices !== 'string' ||
          typeof metadata.openvulcanMediaPrices !== 'string') throw new Error('Invalid price package.')
      const signed = JSON.parse(metadata.openvulcanPrices)
      const secondary = JSON.parse(metadata.openvulcanMediaPrices)
      const next = snapshotOf(signed,secondary)
      if (metadata.version !== npmVersion(next.version) || next.updated > now || compare(next.version,this.snapshot.version) < 0)
        throw new Error('Invalid pricing release.')
      await withFileLock(this.file, async () => {
        let existing
        try { const cached = await load(this.file); existing = snapshotOf(cached?.signed,cached?.secondary) } catch { /* Replace an invalid local cache. */ }
        if (signal.aborted) return
        if (existing && compare(existing.version,next.version) > 0) {
          this.snapshot = existing
          return
        }
        await atomic(this.file, { checkedAt:now, signed, secondary })
        this.snapshot = next
      })
      if (!signal.aborted) this.stale = false
    } catch { if (!signal.aborted) this.stale = true }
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
      ('ref' in choice && !this.snapshot.prices.some(p => priceId(p) === choice.ref || p.legacy?.includes(choice.ref)))))) throw new InvalidSelection()
    return withFileLock(this.rules, async () => {
      const current = await this.view()
      this.lifetime.signal.throwIfAborted()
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
