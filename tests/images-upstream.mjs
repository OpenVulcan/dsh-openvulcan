// The isolated Harness sends real tool calls through its own loop. Only the two upstreams are simulated.
// 隔离宿主通过自身的工具循环执行真实调用，仅模拟模型和图像服务。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

export const fixtureKey = 'ov-fixture-images-local-only'
const seed = JSON.parse(readFileSync(new URL('../packages/model-catalog/builtin.json', import.meta.url)))
const images = JSON.parse(seed.documents.openai).images
const media = JSON.parse(readFileSync(new URL('../packages/usage/media-prices.json', import.meta.url)))
const rates = model=>media.media.find(p=>p.id==='openai/'+model).rules[0].rates
export const selected = images.models.find(m => m.actions.includes('generate') && m.actions.includes('edit') && m.price)
const model = selected.id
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
  const portrait = !edit && body.prompt?.includes('Fixture geometry')
  const wanted = { model, output_format: 'png', prompt: edit ? 'Fixture edit' : 'Fixture', n: 1 }
  if (portrait) {
    assert.match(body.prompt, /Matrix Bot|Helper/)
    assert(!body.prompt.includes('ORDINARY_HISTORY_PROBE'))
    Object.assign(wanted, {prompt:body.prompt, size:'1024x1024'})
  }
  if (edit) {
    const [file] = body.images
    assert.match(file.image_url, /^data:image\/(?:webp|png);base64,/)
    assert(Buffer.from(file.image_url.split(',')[1], 'base64').length > 0)
    wanted.images = [{ image_url: file.image_url }]
  }
  assert.deepEqual(body, wanted)
  log({ endpoint: edit ? 'edit' : 'generate' })
  return Response.json({ data: [{ b64_json: png }], usage: {
    input_tokens: edit ? 10 : 2, input_tokens_details: { text_tokens: 2, image_tokens: edit ? 8 : 0 },
    output_tokens: 5, total_tokens: edit ? 15 : 7,
  } })
}

// The PTC host exposes one executable tool and lists its children in the prompt.
// PTC 宿主只直接提供 run_code，子工具通过提示词中的 tools 命名空间调用。
export function fixtureCall(tools, response, id, tool, args) {
  if (tools.some(t => t.name === 'run_code')) {
    return toolRequest(response, id, 'run_code', JSON.stringify({
      code: 'inspect(JSON.stringify(await tools.' + tool + '(' + JSON.stringify(args) + ')))',
      description: 'Verify integration using ' + tool,
    }))
  }
  return toolRequest(response, id, tool, JSON.stringify(args))
}

// inspect() emits one JSON line. DSH may append a separate sandbox notice.
// inspect() 输出一行 JSON，DSH 可能在其后附加独立的沙箱提示。
function fixtureResult(tools, output) {
  return JSON.parse(tools.some(t => t.name === 'run_code') ? output.split('\n', 1)[0] : output)
}

export function imageTurn(body, tools, response, log) {
  const history = JSON.stringify(body.input)
  if (history.includes('OpenVulcan integration disabled')) {
    const prefix = 'call_disabled_'
    const outputs = body.input.filter(e => e.type === 'function_call_output' && e.call_id.startsWith(prefix))
    const step = outputs.length
    if (step) {
      const output = outputs.at(-1).output
      assert(output && !output.includes(model) && !output.includes('stale.png'))
      log({ endpoint: 'disabled-result', step })
    }
    if (step === 2) return
    const args = step === 0 ? { name: 'image_gen', type: 'help', params: {} }
      : { name: 'image_gen', type: 'run', params: { model, action: 'generate', output: 'stale.png', prompt: 'Fixture' } }
    return fixtureCall(tools, response, prefix + step, name, args)
  }
  const full = history.includes('OpenVulcan integration full')
  const prefix = full ? 'call_full_' : 'call_ov_'
  const outputs = body.input.filter(e => e.type === 'function_call_output' && e.call_id.startsWith(prefix))
  if (full && outputs.length === steps.length && body.input.some(e => e.call_id?.startsWith('call_local_'))) {
    return localTurn(body, tools, response, log)
  }
  const step = outputs.length
  const answer = JSON.stringify(outputs.at(-1)?.output ?? '')
  const program = tools.some(tool => tool.name === 'run_code')
  const visible = program ? history.includes('tools.' + name + ':') : tools.some(tool => tool.name === name)
  const skill = history.includes('openvulcan-image-gen')
  log({ endpoint: 'image-step', full, step, skill, visible, program, answer: answer.slice(0, 240) })
  assert(!history.includes(fixtureKey) && !history.includes(png))
  assert(visible && skill)
  // The active fixture model accepts images even though an external reader is selected.
  // 视觉模型直接看图，已勾选的外部看图服务不应出现在该会话的技能目录。
  assert(!history.includes('openvulcan-image-read'))
  if (step === 1) assert(answer.includes('image_gen') && answer.includes(model))
  if (step === 2) {
    const result = fixtureResult(tools, outputs.at(-1).output)
    const chosen = result.models.find(m => m.model === model)
    assert.equal(chosen?.preferred, true)
    assert.deepEqual(result.models.map(m => m.model), [model])
    assert.equal(chosen.pricing.textInput, rates(model).textIn)
    assert.equal(chosen.pricing.imageRead, rates(model).imageRead)
    assert.equal(chosen.pricing.asOf, new Date(media.updated).toISOString().slice(0,10))
    assert(answer.includes(full ? 'full-access' : 'approval-required'))
  }
  if (step === 3 || step === 4) {
    const { usage, cost } = fixtureResult(tools, outputs.at(-1).output)
    const price = rates(model)
    const inputs = step === 3 ? 0 : 8
    assert.equal(usage.input_tokens_details.image_tokens, inputs)
    assert.equal(cost.total_usd, (2 * price.textIn + inputs * price.imageIn + 5 * price.imageOut) / 1e6)
    assert.equal(cost.estimated, true)
    log({ endpoint: 'image-cost', full, step, usd: cost.total_usd })
  }
  if (step === 3) assert(answer.includes('ov-generated.png'))
  if (step === 4) assert(answer.includes('ov-edited.png'))
  if (!steps[step]) return full ? localTurn(body, tools, response, log) : undefined
  const [tool, args] = steps[step]
  const payload = full ? JSON.parse(JSON.stringify(args).replaceAll('ov-', 'full-ov-')) : args
  return fixtureCall(tools, response, prefix + step, tool, payload)
}

// Real bundled skills and settings, simulated model decisions and provider endpoint.
// 实际加载内置技能，配置和执行共用隔离宿主，仅模拟模型决策和供应商接口。
function localTurn(body, tools, response, log) {
  const prefix = 'call_local_'
  const outputs = body.input.filter(e => e.type === 'function_call_output' && e.call_id.startsWith(prefix))
  const next = (tool, args) => fixtureCall(tools, response, prefix + outputs.length, tool, args)
  const call = (name, type, params = {}) => next('vulcan_tools_call', { name, type, params })
  assert(!JSON.stringify(body.input).includes('local-test-only'))
  const last = outputs.at(-1)?.output
  if (!outputs.length) return next('skill', { name: 'openvulcan-web-search' })
  if (outputs.length === 1) {
    assert(last.includes('media_run') && last.includes('demo-lookup') && !last.includes(model))
    return call('media_run', 'help', { action: 'search' })
  }
  if (outputs.length === 2) {
    const row = fixtureResult(tools, last).routes.find(r => r.model === 'demo-lookup')
    assert.equal(row.account, 'ov-fixture')
    return call('media_run', 'run', { id: row.id, prompt: 'Media fixture' })
  }
  if (outputs.length === 3) {
    assert.equal(fixtureResult(tools, last).result.probe, true)
    return next('skill', { name: 'openvulcan-media-config' })
  }
  if (outputs.length === 4) {
    assert(last.includes('media_config'))
    return call('media_config', 'help')
  }
  const info = fixtureResult(tools, outputs.find(e => e.call_id === prefix + '4').output)
  const rule = info.manifest.routes.find(r => r.model === 'demo-lookup')
  assert(info.targets.some(t => t.account === rule.account))
  assert(info.manifest.routes.some(r => r.action === 'vision' && r.model === 'external-reader'))
  const patch = { revision: info.revision, upsert: [{ ...rule, id: 'lookup-two', model: 'other-lookup' }] }
  if (outputs.length === 5) return call('media_config', 'help', patch)
  const preview = fixtureResult(tools, outputs.find(e => e.call_id === prefix + '5').output)
  assert.deepEqual(preview.insert, ['lookup-two'])
  if (outputs.length === 6) return call('media_config', 'run', { ...patch, digest: preview.digest })
  if (outputs.length === 7) {
    assert.equal(fixtureResult(tools, last).saved, true)
    return call('media_run', 'help', { action: 'search' })
  }
  if (outputs.length === 8) {
    // A route saved by an AI cannot authorize itself.
    // AI 保存的新线路需要用户手动启用。
    assert.deepEqual(fixtureResult(tools, last).routes.map(r => r.model), ['demo-lookup'])
    return next('skill', { name: 'openvulcan-media-list' })
  }
  if (outputs.length === 9) {
    assert(last.includes('media_list'))
    return call('media_list', 'help', { action: 'image_gen' })
  }
  if (outputs.length === 10) {
    const { models: choices, skills } = fixtureResult(tools, last)
    assert.deepEqual(skills, { image_gen: 'openvulcan-image-gen' })
    assert(choices.every(m => m.action === 'image_gen'))
    assert.deepEqual(choices.filter(m => m.provider === 'openai').map(m => m.model), [model])
    assert.deepEqual(choices.filter(m => m.default).map(m => m.model), [model])
    return next('skill', { name: 'openvulcan-video-gen' })
  }
  const mini = JSON.parse(seed.documents.minimax).media.find(entry => entry.providerId === 'minimax-cn')
  assert(last.includes('video_gen') && mini.models.some(m => m.action === 'video_gen' && last.includes(m.id)))
  assert(!last.includes('demo-lookup') && !last.includes(model))
  log({ endpoint: 'local-skill-complete' })
}

function toolRequest(response, id, tool, args) {
  const item = { type: 'function_call', id: 'fc_' + id, call_id: id, name: tool, arguments: args, status: 'completed' }
  return [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress', arguments: '' } },
    { type: 'response.function_call_arguments.delta', item_id: item.id, output_index: 0, delta: item.arguments },
    { type: 'response.function_call_arguments.done', item_id: item.id, output_index: 0, arguments: item.arguments },
    { type: 'response.output_item.done', item, output_index: 0 },
    { type: 'response.completed', response: { ...response, output: [item] } },
  ]
}
