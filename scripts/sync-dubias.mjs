import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, writeFile, rm, rename } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const upstream = 'https://github.com/Ikaleio/dubias.git'
export const vendor = 'packages/openvulcan/vendor/dubias'
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', timeout: 120000 }).trim()
const head = () => git('ls-remote', '--exit-code', upstream, 'refs/heads/main').split(/\s/)[0]
const metadata = () => readFile(vendor + '/dubias.json', 'utf8').then(JSON.parse)
export const resources = ['dubias.mjs', 'dubias.json', 'dubias-LICENSE.txt', 'fzstd-LICENSE.txt']

export async function verifyDubias(checkHead = false) {
  const pin = await metadata()
  assert.equal(pin.repository, upstream)
  assert.match(pin.commit, /^[a-f0-9]{40}$/)
  for (const file of resources.filter(f => f !== 'dubias.json')) {
    assert.equal(hash(await readFile(join(vendor, file))), pin.files[file], 'Dubias resource changed: ' + file)
  }
  if (checkHead) assert.equal(pin.commit, head(), 'Dubias changed. Run pnpm pack:dsh, review and test before publishing.')
  return pin
}

// Build the unmodified TS entry and shared code, without executing upstream install/build scripts.
// 只编译上游原始入口和共享模块，不执行上游仓库的安装或构建脚本。
async function sync(local) {
  const commit = head()
  assert.match(commit, /^[0-9a-f]{40}$/)
  const previous = await metadata().catch(e => { if (e.code !== 'ENOENT') throw e })
  if (previous?.commit === commit) {
    await verifyDubias()
    return console.log('Dubias up to date', commit)
  }
  await mkdir('.temp', { recursive: true })
  const tmp = await mkdtemp(resolve('.temp/dubias-'))
  try {
    const tree = join(tmp, 'tree')
    if (local) {
      await mkdir(tree)
      git('-C', resolve(local), 'archive', '--format=tar', '--output=' + join(tmp, 'code.tar'), commit,
        'sdk/ts/src', 'shared', 'LICENSE', 'bun.lock')
      execFileSync('tar', ['-xf', join(tmp, 'code.tar'), '-C', tree])
    } else {
      git('clone', '--depth=1', '--filter=blob:none', '--sparse', '--single-branch', '--branch', 'main', upstream, tree)
      assert.equal(git('-C', tree, 'rev-parse', 'HEAD'), commit, 'Upstream moved during checkout. Retry sync.')
      git('-C', tree, 'sparse-checkout', 'set', 'shared', 'sdk/ts/src')
    }
    const lock = await readFile(join(tree, 'bun.lock'), 'utf8')
    const integrity = /"fzstd": \["fzstd@0\.1\.1", "", \{\}, "(sha512-[^"]+)"\]/.exec(lock)?.[1]
    assert.equal(integrity, 'sha512-dkuVSOKKwh3eas5VkJy1AW1vFpet8TA/fGmVA5krThl8YcOVE/8ZIoEA1+U1vEn5ckxxhLirSdY837azmbaNHA==',
      'Review the new upstream decompressor before updating Dubias')
    const response = await fetch('https://registry.npmjs.org/fzstd/-/fzstd-0.1.1.tgz', { signal: AbortSignal.timeout(30000) })
    assert(response.ok)
    const bytes = await response.bytes()
    assert.equal('sha512-' + createHash('sha512').update(bytes).digest('base64'), integrity)
    await writeFile(join(tmp, 'fzstd.tgz'), bytes)
    execFileSync('tar', ['-xf', join(tmp, 'fzstd.tgz'), '-C', tmp, 'package/esm/index.mjs', 'package/LICENSE'])
    const output = join(tmp, 'dubias.mjs')
    await build({ absWorkingDir: tree, entryPoints: ['sdk/ts/src/index.ts'], outfile: output, bundle: true,
      platform: 'node', target: 'node24', format: 'esm', charset: 'utf8', legalComments: 'inline',
      alias: { '@lmfpd/shared': join(tree, 'shared'), fzstd: join(tmp, 'package/esm/index.mjs') },
      banner: { js: '/*! Dubias SDK (MIT) and fzstd (MIT). See dubias.json and accompanying licenses. */' } })
    // Match Git's LF checkout before pinning the exact bytes.
    // 先统一到 Git 检出的 LF，再固定文件摘要。
    for (const [source, file] of [[tree, 'dubias-LICENSE.txt'], [join(tmp, 'package'), 'fzstd-LICENSE.txt']]) {
      const license = await readFile(join(source, 'LICENSE'), 'utf8')
      await writeFile(join(tmp, file), license.replace(/\r\n/g, '\n'))
    }
    const files = {}
    for (const file of resources.filter(f => f !== 'dubias.json')) files[file] = hash(await readFile(join(tmp, file)))
    // Check the candidate against the published bank before replacing the pinned SDK.
    // 用官方样本库验证候选 SDK，失败时保留原有版本。
    const sdk = await import(pathToFileURL(output))
    assert.equal(sdk.generateChallenges(3).length, 3)
    assert.deepEqual(sdk.parseNumbers('1, 12, 123'), [1, 12, 123])
    const detector = await sdk.loadDetector({ cache: join(tmp, 'data.bin') })
    const text = Array.from({ length: 310 }, (_, i) => 1 + ((i * 73 + i * i * 13) % 355)).join(', ')
    const result = detector.analyze([299, 300, 301].map(expected_count => ({ expected_count, text })))
    assert(result.replay?.pairs?.length && result.probability === null, 'Replay detection failed')
    await writeFile(join(tmp, 'dubias.json'), JSON.stringify({ repository: upstream, commit, files }, null, 2) + '\n')
    await mkdir(vendor, { recursive: true })
    for (const file of [...Object.keys(files), 'dubias.json']) await rename(join(tmp, file), join(vendor, file))
    await verifyDubias()
    console.log('Dubias verified', commit, detector.builtAt)
  } finally {
    await rm(tmp, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await sync(process.argv[2])
