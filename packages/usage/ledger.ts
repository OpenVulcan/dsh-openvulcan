import { randomUUID, createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Sample } from './prices.ts'

export class HistoryChanged extends Error {}
export type Block = { token: string; records: Sample[] }
export type Checkpoint = { revision: string; token: string }
export type Update = { key: string; revision: string; previous?: string; records: Sample[] }
export const digest = (id: string) => createHash('sha256').update(id).digest('hex')

// Each block is a complete fold of one log. Replacement preserves retry semantics
// and prevents double counting when the same session is restored or rescanned.
// 一份会话日志只对应一个计量块。整块替换保留重试语义，恢复或重扫时不会重复累加。
export class UsageLedger {
  private readonly db: DatabaseSync
  constructor(directory?: string, store?: string) {
    if (directory) mkdirSync(directory, { recursive: true, mode: 0o700 })
    const file = directory ? join(directory, 'history-' + digest(store ?? 'default') + '.sqlite') : ':memory:'
    const db = this.db = new DatabaseSync(file)
    try {
      db.exec('PRAGMA busy_timeout=3000; PRAGMA secure_delete=ON')
      const version = db.prepare('PRAGMA user_version').get()!.user_version
      if (version !== 1 && version !== 0) throw new Error('Unsupported usage database version.')
      if (!version) this.write(() => {
        db.exec(`CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), cursor TEXT NOT NULL, cutoff INTEGER NOT NULL);
          CREATE TABLE IF NOT EXISTS usage (key TEXT PRIMARY KEY, revision TEXT NOT NULL, token TEXT NOT NULL, records TEXT NOT NULL);
          PRAGMA user_version=1`)
        db.prepare('INSERT OR IGNORE INTO state VALUES (1,?,0)').run(randomUUID())
      })
    } catch (error) { db.close(); throw error }
  }

  close() { this.db.close() }

  private write<T>(run: () => T) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = run()
      this.db.exec('COMMIT')
      return value
    } catch (error) { this.db.exec('ROLLBACK'); throw error }
  }

  private state() {
    return this.db.prepare('SELECT cursor,cutoff FROM state WHERE id=1').get() as {cursor: string; cutoff: number}
  }

  lookup() {
    const read = this.db.prepare('SELECT revision,token FROM usage WHERE key=?')
    return (key: string) => read.get(key) as Checkpoint | undefined
  }

  currentSample(key: string) {
    const row = this.db.prepare('SELECT records,token FROM usage WHERE key=?').get(key)
    return row && { token:String(row.token), sample:(JSON.parse(String(row.records)) as Sample[])[0] }
  }

  totals(keys: string[]) {
    const read = this.db.prepare('SELECT records FROM usage WHERE key=?')
    let requests = 0, tokens = 0
    for (const key of keys) {
      const records: Sample[] = JSON.parse(String(read.get(key)!.records))
      for (const row of records) { requests++; tokens += row.total }
    }
    return {requests, tokens}
  }

  isCurrent(cursor: string) { return this.state().cursor === cursor }

  // Live folds only append or correct their last settlement. Keep the existing
  // block format so cold scans, deletion guards and older clients see the same data.
  // 实时计量仅追加或修正上一条结算，沿用原有块格式，兼容补扫、删除保护与旧版本。
  advance(key: string, previous: Checkpoint, revision: string, records: Sample[], replaceAt?: number) {
    return this.write(() => {
      const current = this.lookup()(key)
      if (current?.revision === revision) return current.token
      if (current?.token !== previous.token || current.revision !== previous.revision) throw new HistoryChanged()
      const { cutoff } = this.state()
      const remove = replaceAt !== undefined && replaceAt >= cutoff
      const added = records.filter(row => row.time >= cutoff)
      if (!remove && !added.length) {
        this.db.prepare('UPDATE usage SET revision=? WHERE key=?').run(revision, key)
        return current.token
      }
      const token = randomUUID()
      if (remove) this.db.prepare("UPDATE usage SET records=json_remove(records,'$[#-1]') WHERE key=?").run(key)
      if (added.length) {
        // Both operands are compact JSON arrays. Join them inside SQLite without
        // decoding historical samples or rebuilding the array once per row.
        // 两端均为紧凑 JSON 数组，在数据库内一次拼接，避免重新解析历史或逐行重建。
        this.db.prepare(`UPDATE usage SET records=CASE WHEN records='[]' THEN $delta
          ELSE substr(records,1,length(records)-1) || ',' || substr($delta,2) END WHERE key=$key`)
          .run({ $delta: JSON.stringify(added), $key: key })
      }
      this.db.prepare('UPDATE usage SET revision=?,token=? WHERE key=?').run(revision, token, key)
      this.db.prepare('UPDATE state SET cursor=?').run(randomUUID())
      return token
    })
  }

  replace(updates: Update[], fresh?: Map<string, Block>) {
    if (!updates.length) return
    this.write(() => {
      const { cutoff } = this.state()
      const current = this.lookup()
      const put = this.db.prepare('INSERT OR REPLACE INTO usage VALUES (?,?,?,?)')
      let changed = false
      for (const entry of updates) {
        const existing = current(entry.key)
        // A concurrent reader may already have stored this exact fold.
        // 并发扫描可能已写入同一版本，无需覆盖或使预览失效。
        if (existing?.revision === entry.revision) continue
        if (existing?.token !== entry.previous) throw new HistoryChanged()
        const records = entry.records.filter(row => row.time >= cutoff)
        const token = randomUUID()
        put.run(entry.key, entry.revision, token, JSON.stringify(records))
        fresh?.set(entry.key, { token, records })
        changed = true
      }
      if (changed) this.db.prepare('UPDATE state SET cursor=?').run(randomUUID())
    })
  }

  snapshot(cache: Map<string, Block>, known?: string, fresh?: Map<string, Block>) {
    this.db.exec('BEGIN')
    try {
      const { cursor } = this.state()
      if (cursor === known) return { cursor, blocks: cache }
      const blocks = new Map<string, Block>()
      const read = this.db.prepare('SELECT records FROM usage WHERE key=?')
      const index = this.db.prepare('SELECT key,token FROM usage').all() as {key: string; token: string}[]
      for (const {key, token} of index) {
        // A different process can replace or clear the block between transactions.
        // 两次事务之间可能发生其他进程写入或清理，只有令牌一致才可复用。
        const old = fresh?.get(key) ?? cache.get(key)
        blocks.set(key, old?.token === token ? old : { token, records: JSON.parse(String(read.get(key)!.records)) })
      }
      return { cursor, blocks }
    } finally { this.db.exec('COMMIT') }
  }

  // Only an explicitly confirmed cleanup advances the boundary. Reapply it even
  // to late imports from logs still present in DSH, including across restarts.
  // 仅手动确认会推进清理边界。仍留在宿主中的旧日志，重启后也不能重新导入已清理的用量。
  clear(expected: string, before: number) {
    if (!Number.isSafeInteger(before) || before <= 0 || before > Date.now() + 1) throw new HistoryChanged()
    this.write(() => {
      const state = this.state()
      if (state.cursor !== expected || before <= state.cutoff) throw new HistoryChanged()
      const update = this.db.prepare('UPDATE usage SET records=?,token=? WHERE key=?')
      const keys = this.db.prepare('SELECT key FROM usage').all()
      const read = this.db.prepare('SELECT records FROM usage WHERE key=?')
      for (const {key} of keys) {
        const records: Sample[] = JSON.parse(String(read.get(key!)!.records))
        const kept = records.filter(row => row.time >= before)
        if (kept.length !== records.length) update.run(JSON.stringify(kept), randomUUID(), key!)
      }
      this.db.prepare('UPDATE state SET cutoff=?, cursor=?').run(before, randomUUID())
    })
  }
}
