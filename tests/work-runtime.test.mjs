import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { acceptWorkResult, attachOffice, callScript, hostRuntime } from '../packages/skills/host-runtime.mjs'

function session({ remote = false, office = 'dsh-office', declared = true } = {}) {
  const tools = new Set(['skill'])
  const calls = []
  const ctx = {
    workingDirectory: { host: () => remote },
    tools: { getRegistration: name => tools.has(name) ? name : undefined },
    skills: { list: async () => office ? [{ name: 'office', provider: office, invocation: { modelInvocable: true } }] : [] },
  }
  const exec = { agent: { session: {} }, toolStep: { declares: () => declared } }
  const invoke = async (name, args) => {
    calls.push({ name, args })
    if (name === 'skill') {
      tools.add('document_recalculate')
      return { provider: office }
    }
    if (name === 'load_workspace_dependencies') return { python: path.resolve('python'), pythonDistributions: { sample: '1.2.3' } }
    throw new Error('Permission denied by DSH')
  }
  const adapter = hostRuntime(ctx, exec, process.cwd(), () => invoke)
  function run(id, kind = 'official', args = { path: path.resolve('data.xlsx') }) {
    return adapter.hostContext({ record: { id: 'openvulcan.work', source: { kind } }, tool: { id }, args })
  }
  return { tools, calls, run, resolve: () => adapter.resolveHostRuntime({ host: 'dsh', language: 'python' }) }
}

test('stage identity stays private and belongs to the producing agent, digest, action and path', async () => {
  const agent = {}
  const record = { id: 'openvulcan.work', source: { kind: 'official' }, digest: 'one' }
  const args = { path: path.resolve('.vulcan-work-form.pdf') }
  const receipt = { intermediate: true, output_path: args.path, stage_identity: 'original' }
  const pending = (owner, skill = record, input = args, id = 'pdf_fill_form') =>
    hostRuntime({}, { agent: owner }, '.').hostContext({ record: skill, tool: { id }, args: input })
  const visible = acceptWorkResult(agent, record, 'pdf_compose', { intermediate: true }, receipt)
  assert.deepEqual(visible, { intermediate: true, output_path: args.path })
  assert.equal(await pending({}), undefined)
  assert.equal(await pending(agent, { ...record, digest: 'two' }), undefined)
  assert.equal(await pending(agent, { ...record, source: { kind: 'local' } }), undefined)
  assert.equal(await pending(agent, record, { path: args.path + '.pdf' }), undefined)
  assert.equal(await pending(agent, record, args, 'pdf_inspect'), undefined)
  assert.deepEqual(await pending(agent), { stage_identity: receipt.stage_identity })
  acceptWorkResult(agent, record, 'pdf_fill_form', args, { intermediate_removed: false })
  assert.deepEqual(await pending(agent), { stage_identity: receipt.stage_identity })
  acceptWorkResult(agent, record, 'pdf_fill_form', args, { intermediate_removed: true })
  assert.equal(await pending(agent), undefined)
})

test('only a local DSH session with workspace dependencies can supply Python', async () => {
  const remote = session({ remote: true })
  remote.tools.add('load_workspace_dependencies')
  const local = session()
  for (const host of [remote, local]) {
    await assert.rejects(host.resolve(), { code: 'host_runtime_unavailable' })
    assert.deepEqual(host.calls, [])
  }
  local.tools.add('load_workspace_dependencies')
  assert.deepEqual(await local.resolve(), { host: 'dsh', interpreter: path.resolve('python'), packages: { sample: '1.2.3' } })
})

test('basic reads and nonofficial actions do not activate Office, even when Office is unavailable', async () => {
  for (const office of [null, 'project']) {
    const { run, calls } = session({ office })
    assert.equal(await run('xlsx_read_range'), undefined)
    assert.equal(await run('xlsx_recalculate', 'local'), undefined)
    await assert.rejects(run('xlsx_recalculate'), { code: 'host_runtime_unavailable' })
    assert.deepEqual(calls, [])
  }
})

test('activation respects a frozen tool step and DSH rejection is final', async () => {
  const first = session({ declared: false })
  await assert.rejects(first.run('xlsx_recalculate'), { code: 'office_activated' })
  assert.deepEqual(first.calls, [{ name: 'skill', args: { name: 'office' } }])
  const next = session()
  next.tools.add('document_recalculate')
  await assert.rejects(next.run('xlsx_recalculate'), /Permission denied/)
  assert.deepEqual(next.calls, [{ name: 'document_recalculate', args: { input: path.resolve('data.xlsx'), format: 'xlsx' } }])
})

test('only approved native attachments can feed previews or OCR', async () => {
  const image = { attachmentId: 'page', page: 1, mediaType: 'image/png', width: 10, height: 10, bytes: 1 }
  const ctx = {
    tools: { getRegistration: () => true },
    get: key => key === 'attachments' ? { imageHostPath: () => path.resolve('approved.png') } : undefined,
  }
  let content = []
  let shown
  const provider = () => async (name, params, signal, onContent) => {
    assert.equal(name, 'document_render')
    assert(!('output_path' in params))
    onContent(content)
    return { pageCount: 1, images: [image], missingFonts: [] }
  }
  const adapter = hostRuntime(ctx, { agent: {} }, '.', provider, blocks => { shown = blocks })
  const host = (id, args) => adapter.hostContext({
    record: { source: { kind: 'official' }, id: 'openvulcan.work' }, tool: { id }, args: { path: path.resolve('doc.pdf'), ...args },
  })
  await assert.rejects(host('document_render', { output_path: 'relative.png' }), { code: 'invalid_arguments' })
  await assert.rejects(host('document_render'), { code: 'host_runtime_unavailable' })
  await assert.rejects(host('pdf_ocr_pages', { start_page: 1, end_page: 1 }), { code: 'host_runtime_unavailable' })
  assert.equal(shown, undefined)
  content = [{ type: 'image', attachment: image }]
  await host('pdf_ocr_pages', { start_page: 1, end_page: 1 })
  assert.equal(shown, undefined)
  const render = await host('document_render', { output_path: path.resolve('output.png') })
  assert.equal(render.images[0].path, path.resolve('approved.png'))
  assert.deepEqual(shown, content)
})

function officeHook() {
  let post
  const guide = { hidden: new Map([['pdf_inspect', {}]]), candidate: { locator: 'one' } }
  const settings = { visible: true, guide }
  const ctx = {
    on(event, fn) { assert.equal(event, 'tools/post-execute'); post = fn },
    tools: { get: name => settings.unavailable === name ? undefined : { name }, getRegistration: () => true },
    workingDirectory: { host: () => settings.remote },
  }
  attachOffice(ctx, () => settings.guide, async () => settings.visible)
  const exec = { agent: { session: {} }, name: 'skill', toolStep: { declares: () => true } }
  const native = { name: 'office', provider: 'dsh-office' }
  const result = { value: native, content: [{ type: 'text', text: 'original' }] }
  const call = (request = {}, response = {}, decision = { kind: 'accept' }) =>
    post({ ...exec, ...request }, { ...result, ...response }, async () => decision)
  return { call, settings, guide, result }
}

test('Office hints are scoped to one visible Work revision and preserve the accepted response', async () => {
  const { call, settings, guide, result } = officeHook()
  const replies = await Promise.all([call(), call()])
  const hinted = replies.filter(item => item.content)
  assert.equal(hinted.length, 1)
  assert.deepEqual(hinted[0].content.slice(0, -1), result.content)
  assert.match(hinted[0].content.at(-1).text, /vulcan-work/)
  assert.equal(result.content.length, 1)
  assert.equal((await call()).content, undefined)
  assert((await call({ agent: { session: {} } })).content)
  settings.guide = { ...guide, candidate: { locator: 'two' } }
  assert((await call()).content)
})

test('Office never suggests a hidden, shadowed, remote, nested or already loaded Work guide', async () => {
  const { call, settings, guide } = officeHook()
  for (const change of [{ guide: undefined }, { guide: { ...guide, hidden: new Map() } }, { visible: false },
    { remote: { id: 'remote' } }, { unavailable: 'vulcan_skills_call' }, { unavailable: 'load_workspace_dependencies' }]) {
    const previous = { ...settings }
    Object.assign(settings, change)
    assert.equal((await call()).content, undefined)
    for (const key of Object.keys(change)) settings[key] = previous[key]
  }
  assert.equal((await call({ parent: {} })).content, undefined)
  assert.equal((await call({ toolStep: { declares: () => false } })).content, undefined)
  assert.equal((await call({}, { value: { name: 'office', provider: 'project' } })).content, undefined)
  assert.equal((await call({}, { value: { name: 'vulcan-work', provider: 'vulcan-skills' } })).content, undefined)
  assert.equal((await call()).content, undefined)
})

test('Office recommendations respect DSH blocks, errors and filtered projections', async () => {
  const { call } = officeHook()
  for (const decision of [{ kind: 'block', feedback: [] }, { kind: 'accept', value: {} }, { kind: 'accept', content: [] }]) {
    assert.equal(await call({}, {}, decision), decision)
  }
  assert.equal((await call({}, { isError: true })).content, undefined)
  assert((await call()).content)
})

test('official Work resumes ordered readback pages in the same context before result retention', async () => {
  const record = { id: 'openvulcan.work', source: { kind: 'official' } }
  const args = { files: ['one', 'two', 'three'].map(path => ({ path })) }
  const context = { signal: new AbortController().signal }
  const calls = []
  const runtime = { async call(id, tool, input, ctx) {
    assert.equal(ctx, context)
    assert.equal(input.files, args.files)
    calls.push(input.start_file ?? 1)
    if (!input.start_file) return { results: [{ path: 'one', data: {} }], next_file: 2 }
    return { results: [{ path: 'two', error: 'invalid' }, { path: 'three', data: {} }], next: 'done' }
  } }
  const result = await callScript(runtime, record, 'document_readback', args, context)
  assert.deepEqual(calls, [1, 2])
  assert.equal(result.failed, 1)
  assert.deepEqual(result.results.map(r => r.path), args.files.map(f => f.path))
  assert.equal(result.next_file, undefined)
  assert.equal(args.start_file, undefined)
  for (const [source, tool] of [['local', 'document_readback'], ['official', 'xlsx_edit']]) {
    const single = await callScript(runtime, { ...record, source: { kind: source } }, tool, args, context)
    assert.equal(single.next_file, 2)
  }
  assert.deepEqual(calls, [1, 2, 1, 1])
  const stuck = { call: () => ({ results: [], next_file: 1 }) }
  await assert.rejects(callScript(stuck, record, 'document_readback', args, context), { code: 'invalid_result' })
  const cancelled = { signal: AbortSignal.abort() }
  await assert.rejects(callScript({ call: () => ({ results: [{ path: 'one' }], next_file: 2 }) },
    record, 'document_readback', args, cancelled), { name: 'AbortError' })
})
