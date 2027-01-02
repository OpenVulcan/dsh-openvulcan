import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { generateChallenges } from '../packages/openvulcan/vendor/dubias/dubias.mjs'
import { promptRenderer, PROMPT_FONT_URL } from '../packages/openvulcan/vendor/dubias/dubias-image.mjs'
import { verifyDubias } from '../scripts/sync-dubias.mjs'

test('the pinned Dubias renderer and packaged subset produce a PNG without the prompt in metadata', async () => {
  await verifyDubias()
  const render = promptRenderer(new Uint8Array(await readFile(PROMPT_FONT_URL)).buffer)
  const [question] = generateChallenges(1)
  const { png, text } = await render(question.prompt)
  assert(text.trim() && !text.includes(question.prompt))
  const data = Buffer.from(png, 'base64')
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert(data.readUInt32BE(16) > 0 && data.readUInt32BE(20) > 0)
  const chunks = []
  for (let offset = 8; offset < data.length; offset += 12 + data.readUInt32BE(offset)) {
    chunks.push(data.toString('ascii', offset + 4, offset + 8))
  }
  assert.equal(chunks[0], 'IHDR')
  assert(chunks.includes('IDAT'))
  assert.equal(chunks.at(-1), 'IEND')
  assert(!chunks.some(chunk => ['tEXt', 'zTXt', 'iTXt', 'eXIf'].includes(chunk)))
})
