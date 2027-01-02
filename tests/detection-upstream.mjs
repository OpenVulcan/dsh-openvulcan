// Loaded only by the isolated --detection host, after the normal matrix fixtures.
// 只在指纹回归的隔离宿主中载入，检查适配器最终发出的请求。
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

const network = globalThis.fetch
let sequence = 0
globalThis.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input)
  if (!url.startsWith('https://vision-fixture.invalid/')) return network(input, init)
  const request = new Request(input, init)
  assert.equal(request.headers.get('authorization'), 'Bearer fixture-vision')
  assert.equal(url, 'https://vision-fixture.invalid/v1/chat/completions')
  const body = await request.json()
  assert(!body.tools?.length)
  assert.deepEqual(body.messages.map(m => m.role), ['user'])
  const { content } = body.messages[0]
  const images = Array.isArray(content) ? content.filter(p => p.type === 'image_url') : []
  const text = typeof content === 'string' ? content : content.map(p => p.text ?? '').join(' ')
  if (images.length) {
    assert.equal(images.length, 1)
    // DSH may send a JPEG preview plus its attachment digest instead of the original PNG.
    // 宿主可把 PNG 转为 JPEG 预览并附带摘要，摘要中的数字不属于题目。
    assert.match(images[0].image_url.url.slice(0, 32), /^data:image\/(?:png;base64,iVBOR|jpeg;base64,\/9j\/)/)
    const instruction = content.filter(p => p.type === 'text' && !p.text.startsWith('Image sha256:')).map(p => p.text).join(' ')
    assert(instruction.trim() && !instruction.includes('355'))
    assert(!text.replace(/sha256:[a-f0-9]+/gi, '').match(/\b355\b/))
  } else assert(text.includes('355'))
  appendFileSync(join(process.env.DSH_HOME, 'detection.jsonl'), JSON.stringify({ images: images.length }) + '\n')
  const id = ++sequence
  let seed = id
  const output = Array.from({ length: 310 }, () => {
    seed = seed * 16807 % 2147483647
    return (seed % 355) + 1
  }).join(', ')
  const usage = { prompt_tokens: 100, completion_tokens: 610, total_tokens: 710 }
  const chunks = [{ delta: { role: 'assistant', content: output }, finish_reason: null }, { delta: {}, finish_reason: 'stop' }]
  return new Response(chunks.map(chunk => 'data: ' + JSON.stringify({
    id: 'chatcmpl-fp-' + id, created: 1000, model: body.model, object: 'chat.completion.chunk',
    choices: [{ index: 0, ...chunk }], ...(chunk.finish_reason && { usage }),
  }) + '\n\n').join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
}
