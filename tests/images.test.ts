import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { imageHelp, imageOptions } from '../packages/media/options.ts'
import { requestImage } from '../packages/media/images.ts'
import { type ImageModel } from '../packages/model-catalog/runtime.ts'

const basic: ImageModel = {
  id: 'test', name: 'Image model', formats: ['png', 'jpeg', 'webp'], actions: ['edit', 'generate'],
  quality: ['auto', 'high'], maxImages: 2, mask: true, markup: false,
}
const enhanced: ImageModel = { ...basic, id: 'enhanced', complexity: ['low', 'high'], markup: true }
const models = [basic, enhanced]
const source = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const png = Buffer.from(source, 'base64')
const opts = { model: basic.id, action: 'generate', prompt: 'Test', output: 'art/new.png' }
const signal = new AbortController().signal
const key = async () => 'fixture-secret'
const reply = () => Response.json({ data: [{ b64_json: source, revised_prompt: 'not for history' }],
  usage: { total_tokens: 42, unsupported: 'ignore' } })

test('help is model-aware and parameters are closed before dispatch', () => {
  const filtered = imageHelp({ model: enhanced.id }, models)
  assert.deepEqual(filtered.models.map(m => m.model), [enhanced.id])
  assert.deepEqual(filtered.models.find(m => m.model === enhanced.id)?.complexity, enhanced.complexity)
  assert.throws(() => imageHelp({ model: 'other' }, models))
  assert.throws(() => imageHelp({ apiKey: 'ref' }, models))
  for (const extra of [
    { action: 'delete' }, { quality: 'secret' }, { model: 'unknown' }, { size: '1025x1024' },
    { size: '16x16' }, { size: '3840x3840' }, { size: '3840x512' }, { complexity: 'high' },
    { output: 'a.exe' }, { output: 'a.jpg', background: 'transparent' }, { output_format: 'jpeg' },
    { output_compression: 80 }, { output: 'image.webp', output_compression: -1 }, { n: 2 },
    { images: ['a.png'] }, { action: 'edit' }, { action: 'edit', images: ['a.png'], markup: 'b.png' },
    { action: 'edit', images: ['a.png', 'b.png', 'c.png'] },
    { model: enhanced.id, action: 'edit', images: ['a.png'], mask: 'b.png', markup: 'c.png' },
    { url: 'https://example.invalid' }, { prompt: ' ' }, { prompt: 'a'.repeat(32001) },
  ]) assert.throws(() => imageOptions({ ...opts, ...extra }, models))
  assert.equal(imageOptions({ ...opts, output: 'a.jpg', output_compression: 75 }, models).format, 'jpeg')
})

test('generate and edit only send supported parameters, preserve input order and never return image bytes', async t => {
  const requests: Request[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error')
    requests.push(new Request(url, init))
    return reply()
  })
  const paths: string[] = []
  const files = { read: async (path: string) => { paths.push(path); return png },
    write: async (data: Uint8Array) => { assert.deepEqual(Buffer.from(data), png) } }
  const result = await requestImage(files, imageOptions(opts, models), key, signal)
  assert.deepEqual(result.usage, { total_tokens: 42 })
  assert(!JSON.stringify(result).includes(source))
  const edit = { ...opts, model: enhanced.id, action: 'edit', images: ['first.png', 'second.png'],
    markup: 'overlay.png', quality: 'high', complexity: 'low', size: '1024x1024' }
  await requestImage(files, imageOptions(edit, models), key, signal)
  assert.deepEqual(paths, [...edit.images, edit.markup])
  const generation = requests.find(req => req.url === 'https://api.openai.com/v1/images/generations')
  const editing = requests.find(req => req.url === 'https://api.openai.com/v1/images/edits')
  assert(generation && editing)
  assert.equal(generation.headers.get('authorization'), 'Bearer fixture-secret')
  assert.deepEqual(await generation.json(), { model: opts.model, prompt: opts.prompt, n: 1, output_format: 'png' })
  const body = await editing.json()
  assert.equal(body.images.length, edit.images.length)
  assert.equal(body.markup.image_url, 'data:image/png;base64,' + source)
  assert.equal(body.complexity, 'low')
  assert(!JSON.stringify(body).includes('first.png'))
})

test('bad raster data and cancellation fail before credentials or network are touched', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => reply())
  const load = t.mock.fn(key)
  const files = { read: async () => Buffer.from('not an image'), write: async () => assert.fail() }
  const input = imageOptions({ ...opts, action: 'edit', images: ['input.png'] }, models)
  await assert.rejects(requestImage(files, input, load, signal))
  await assert.rejects(requestImage(files, input, load, AbortSignal.abort()))
  assert.equal(request.mock.callCount(), 0)
  assert.equal(load.mock.callCount(), 0)
})

test('uncertain dispatch, bad responses and write failures never repeat a charge or disclose raw payloads', async t => {
  const files = { read: async () => png, write: t.mock.fn(async () => { throw new Error('private') }) }
  for (const response of [null, Response.json({ message: 'private' }, { status: 429 }),
    Response.json({ data: [{ b64_json: 'private' }] }), Response.json({ data: [] }),
    new Response('private', { headers: { 'Content-Length': String(Number.MAX_SAFE_INTEGER) } }), reply()]) {
    const request = t.mock.method(globalThis, 'fetch', async () => {
      if (!response) throw new Error('private')
      return response
    })
    await assert.rejects(requestImage(files, imageOptions(opts, models), key, signal),
      (e: Error) => !/fixture-secret|private/.test(e.message))
    assert.equal(request.mock.callCount(), 1)
    request.mock.restore()
  }
  assert.equal(files.write.mock.callCount(), 1)
})
