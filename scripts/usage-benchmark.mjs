// Run with node --import tsx scripts/usage-benchmark.mjs. No network or user data.
// 用隔离目录对比轮询定价指纹计算，不读用户配置、不联网。
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PriceStore } from '../packages/usage/store.ts'

const dir = await mkdtemp(join(tmpdir(), 'ov-pricing-perf-'))
const store = new PriceStore(dir)
const iterations = 100
const old = data => createHash('sha256').update(JSON.stringify(data)).digest('base64url')
const current = data => store.priceVersion(data)
const median = times => times.sort((a,b) => a-b)[Math.floor(times.length / 2)]
try {
  const original = await store.view()
  const expected = old(original)
  const bench = async (read, change) => {
    const measure = async fn => {
      const t = performance.now()
      for (let i = 0; i < iterations; i++) {
        const view = read ? await store.view() : { ...original }
        if (change) view.revision = String(i)
        const value = fn(view)
        if (!change) assert.equal(value, expected)
      }
      return (performance.now() - t) / iterations
    }
    const before = [], after = []
    for (let i = 0; i < 7; i++) {
      if (i % 2) after.push(await measure(current))
      before.push(await measure(old))
      if (!(i % 2)) after.push(await measure(current))
    }
    const ratio = median(before) / median(after)
    return { beforeMs: median(before), afterMs: median(after), ratio }
  }
  console.log(JSON.stringify({ node: process.version, platform: process.platform, iterations, trials: 7,
    bytes: Buffer.byteLength(JSON.stringify(original)), fingerprint: await bench(false, false),
    readAndFingerprint: await bench(true, false), changed: await bench(false, true) }, null, 2))
} finally {
  store.dispose()
  await rm(dir, { recursive: true, force: true })
}
