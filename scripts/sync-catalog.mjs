import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { validateIndex, validateProvider } from '../packages/model-catalog/runtime.ts'

const root = 'packages/model-catalog/'
const publicKey = (await readFile(root + 'release.pub', 'utf8')).replaceAll('\r\n', '\n')
const { index } = JSON.parse(await readFile(process.argv[2], 'utf8'))
validateIndex(index, publicKey)
const documents = {}
for (const [id, meta] of Object.entries(index.providers)) {
  const file = join(dirname(process.argv[2]), id + '-' + meta.version + '.json')
  const { document } = JSON.parse(await readFile(file, 'utf8'))
  validateProvider(id, meta, document)
  documents[id] = document
}
await writeFile(root + 'builtin.json', JSON.stringify({ publicKey, index, documents }, null, 2) + '\n')
console.log('Pinned ' + Object.keys(documents).join(', ') + ' / ' + index.version)
