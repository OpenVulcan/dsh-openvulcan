// The isolated Harness sends real tool calls through its own loop. Only the two upstreams are simulated.
// 隔离宿主通过自身的工具循环执行真实调用，仅模拟模型和图像服务。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

export const fixtureKey = 'ov-fixture-images-local-only'
const seed = JSON.parse(readFileSync(new URL('../packages/model-catalog/builtin.json', import.meta.url)))
const model = JSON.parse(seed.document).images.models.find(m => m.actions.includes('generate') && m.actions.includes('edit')).id
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const name = 'vulcan_tools_call'
const steps = [
  ['skill', { name: 'openvulcan-image-gen' }],
  [name, { name: 'image_gen', type: 'help', params: {} }],
  [name, { name: 'image_gen', type: 'run', params: { action: 'generate', model, prompt: 'Fixture', output: 'ov-generated.png' } }],
  [name, { name: 'image_gen', type: 'run', params: { action: 'edit', model, prompt: 'Fixture edit', images: ['ov-generated.png'], output: 'ov-edited.png' } }],
]

export async function imageAPI(request, log) {
  assert.equal(request.headers.get('authorization'), 'Bearer ' + fixtureKey)
  const body = await request.json()
  const edit = request.url.endsWith('/edits')
  const wanted = { model, output_format: 'png', prompt: edit ? 'Fixture edit' : 'Fixture', n: 1 }
  if (edit) {
    const [file] = body.images
    assert.match(file.image_url, /^data:image\/(?:webp|png);base64,/)
    assert(Buffer.from(file.image_url.split(',')[1], 'base64').length > 0)
    wanted.images = [{ image_url: file.image_url }]
  }
  assert.deepEqual(body, wanted)
  log({ endpoint: edit ? 'edit' : 'generate' })
  return Response.json({ data: [{ b64_json: png }], usage: { input_tokens: 2, output_tokens: 5, total_tokens: 7 } })
}

export function imageTurn(body, tools, response, log) {
  const history = JSON.stringify(body.input)
  const full = history.includes('OpenVulcan integration full')
  const prefix = full ? 'call_full_' : 'call_ov_'
  const outputs = body.input.filter(e => e.type === 'function_call_output' && e.call_id.startsWith(prefix))
  const step = outputs.length
  const answer = JSON.stringify(outputs.at(-1)?.output ?? '')
  const visible = JSON.stringify(tools).includes(name)
  const skill = history.includes('openvulcan-image-gen')
  log({ endpoint: 'image-step', full, step, skill, visible, answer: answer.slice(0, 240) })
  assert(!history.includes(fixtureKey) && !history.includes(png))
  assert(visible && skill)
  if (step === 1) assert(answer.includes('image_gen'))
  if (step === 2) {
    assert(answer.includes(model))
    assert(answer.includes(full ? 'full-access' : 'approval-required'))
  }
  if (step === 3) assert(answer.includes('ov-generated.png'))
  if (step === 4) assert(answer.includes('ov-edited.png'))
  if (!steps[step]) return
  const [tool, args] = steps[step]
  const payload = JSON.stringify(args)
  const item = { type: 'function_call', id: 'fc_' + prefix + step, call_id: prefix + step, name: tool,
    arguments: full ? payload.replaceAll('ov-', 'full-ov-') : payload, status: 'completed' }
  return [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', arguments: '' } },
    { type: 'response.function_call_arguments.delta', item_id: item.id, output_index: 0, delta: item.arguments },
    { type: 'response.function_call_arguments.done', item_id: item.id, output_index: 0, arguments: item.arguments },
    { type: 'response.output_item.done', item, output_index: 0 },
    { type: 'response.completed', response: { ...response, output: [item] } },
  ]
}
