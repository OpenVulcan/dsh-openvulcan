import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { versions } from './versions.mjs'

export async function dynamic(dir, home, node) {
  const outfile = resolve(dir, 'openvulcan-dynamic-' + randomUUID() + '.mjs')
  const compiler = '@deepseek-ai/dsh-llm-pi-ai/src/config.ts'
  await build({ entryPoints: ['tests/dynamic.mjs'], outfile, bundle: true,
    alias: { [compiler]: fileURLToPath(import.meta.resolve(compiler)) },
    platform: 'node', format: 'esm', packages: 'external', target: 'node24' })
  try { execFileSync(node, [outfile, home], { stdio: 'inherit', windowsHide: true }) }
  finally { unlinkSync(outfile) }
}
if (import.meta.main) {
  for (const version of versions) {
    console.log(version)
    await dynamic(resolve('.matrix', version), mkdtempSync(join(tmpdir(), 'ov-dynamic-')), process.env.MATRIX_NODE || process.execPath)
  }
}
