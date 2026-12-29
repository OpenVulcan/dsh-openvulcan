import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { hostRuntime } from '../packages/skills/host-runtime.mjs'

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
