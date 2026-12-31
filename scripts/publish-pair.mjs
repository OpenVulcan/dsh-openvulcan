import assert from 'node:assert/strict'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { verifyDubias } from './sync-dubias.mjs'
import manifest from '../packages/openvulcan/package.json' with { type: 'json' }
import { archive, primaryName, runtimeName } from './package-names.mjs'

const registry = 'https://registry.npmjs.org/'
const semver = createRequire(new URL('../packages/openvulcan/package.json', import.meta.url))('semver')
const publish = process.argv.includes('--publish')
const verify = process.argv.includes('--verify')
assert.deepEqual(process.argv.slice(2), publish ? ['--publish'] : verify ? ['--verify'] : [])
const digest = data => 'sha512-' + createHash('sha512').update(data).digest('base64')
const pair = JSON.parse(readFileSync('dist/dsh-pair.json'))
if (!verify) {
  const pin = await verifyDubias(true)
  assert(pair.every(pkg => pkg.dubias === pin.commit), 'Repack both archives with the current Dubias SDK')
}
assert.deepEqual(pair.map(pkg => pkg.name), [primaryName, runtimeName])
assert.match(manifest.version, /^\d+\.\d+\.\d+$/, 'Only stable release versions can use latest')

async function request(url) {
  const target = new URL(url)
  assert.equal(target.origin, new URL(registry).origin)
  for (let attempt = 1; ; attempt++) {
    target.searchParams.set('check', Date.now())
    try {
      const result = await fetch(target, { redirect: 'error', signal: AbortSignal.timeout(30000) })
      if (result.status < 500 || attempt === 3) return result
      await result.body?.cancel()
    } catch (error) {
      if (attempt === 3) throw error
    }
    await delay(2000 * attempt)
  }
}

// Check both packages before either write. Never retry an upload on a timeout.
// 写入前同时检查两个发布目标，超时只重查公开结果，不自动再次上传。
const pending = []
for (const pkg of pair) {
  const { name, version, filename, integrity } = pkg
  assert.equal(version, manifest.version)
  assert.equal(filename, archive(pkg))
  assert.match(filename, /^[a-z0-9.-]+\.tgz$/)
  assert.equal(digest(readFileSync('dist/' + filename)), integrity)
  const response = await request(registry + encodeURIComponent(name))
  assert(response.ok || response.status === 404, 'Registry preflight failed for ' + name)
  const metadata = response.ok ? await response.json() : {}
  if (response.ok) {
    assert.equal(metadata.name, name)
    assert(metadata.maintainers.some(account => account.name === 'openvulcan'), 'Unexpected publisher: ' + name)
    const latest = metadata['dist-tags']?.latest
    if (publish) assert.notEqual(latest, '0.0.0-stage', 'First publication pending, use --verify')
    if (latest) assert(semver.lte(latest, version), 'Refusing to roll back latest: ' + name)
  }
  const existing = metadata.versions?.[version]
  if (existing) assert.equal(existing.dist.integrity, integrity, 'Published version differs: ' + name)
  else pending.push(pkg)
  console.log(name, version, existing ? 'already published' : 'ready', integrity)
}

if (publish) {
  for (const { filename, integrity } of pending) {
    const file = './dist/' + filename
    assert.equal(digest(readFileSync(file)), integrity)
    execSync('npm publish ' + file + ' --registry=' + registry + ' --access public --tag latest --ignore-scripts --loglevel=warn',
      { stdio: 'inherit' })
  }
}
if (publish || verify) {
  const deadline = Date.now() + 10 * 60_000
  for (const { name, version, integrity } of pair) {
    for (;;) {
      const response = await request(registry + encodeURIComponent(name) + '/latest')
      if (response.ok) {
        const metadata = await response.json()
        if (metadata.version === version) {
          assert.equal(metadata.name, name)
          assert.equal(metadata.dist.integrity, integrity)
          const file = await request(metadata.dist.tarball)
          if (file.ok) {
            assert.equal(digest(await file.bytes()), integrity)
            console.log('Verified public latest and archive:', name, version)
            break
          }
        }
      }
      if (Date.now() >= deadline) throw new Error('Publication pending, check the registry before retrying: ' + name)
      await delay(5000)
    }
  }
}
