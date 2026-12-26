import { readFile, writeFile } from 'node:fs/promises'
import { validateIndex, validateProvider } from '../packages/model-catalog/runtime.ts'

const root = 'packages/model-catalog/'
const publicKey = (await readFile(root + 'release.pub', 'utf8')).replaceAll('\r\n', '\n')
const { index, document } = JSON.parse(await readFile(process.argv[2], 'utf8'))
validateIndex(index, publicKey)
const provider = validateProvider('openai', index.providers.openai, document)
await writeFile(root + 'builtin.json', JSON.stringify({ publicKey, index, document }, null, 2) + '\n')
console.log('Pinned OpenAI ' + provider.version + ' / ' + index.version)
