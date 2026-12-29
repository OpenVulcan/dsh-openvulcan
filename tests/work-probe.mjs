import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

export const name = 'work-test'
export const inject = ['llm', 'tools', 'agents', 'agentPresets', 'profileContext', 'skills', 'vulcanSkillsStartup', 'workingDirectory']
export function apply(ctx, { noOffice }) {
  // Only advertise image input to the local renderer. No inference provider or API key is used.
  // 仅为本地渲染声明图像输入，不调用推理或使用账号凭据。
  ctx.llm.registerAdapter(['work-fixture'], {
    providerInfo: id => ({ id, name: 'Work test' }),
    providerRetryPolicy: () => undefined, listModels: async () => [],
    resolveModel: async (provider, id) => ({ id, name: 'Offline', provider, inputModalities: ['text', 'image'] }),
  })
  const cwd = ctx.profileContext.cwd
  const at = name => path.join(cwd, name)
  let deny = false
  ctx.on('tools/pre-execute', (exec, next) =>
    deny && exec.name === 'document_convert' ? { kind: 'deny', reason: 'work-probe-denial' } : next())
  async function verify(preset) {
    assert(!ctx.profileContext.startedBundles.includes('@deepseek-ai/dsh-office-frame-forwarding-bundle'))
    const { ManagedSkills } = process.env.OV_SKILLS_RUNTIME
      ? await import(pathToFileURL(path.join(process.env.OV_SKILLS_RUNTIME, 'src/core.js')).href)
      : await import('vulcanskills/core')
    const store = new ManagedSkills([], process.env.VULCANSKILLS_HOME)
    const id = 'openvulcan.work'
    const signal = AbortSignal.timeout(120000)
    const create = () => ctx.agents.create({
      sessionId: randomUUID(), agentOptions: { provider: 'work-fixture', model: 'offline' }, meta: { cwd, agentPreset: preset },
      setup: async inner => { await ctx.agentPresets.mount(inner, preset) },
    })
    const { agent, dispose } = await create()
    const ptc = preset === 'ptc'
    let lastContent
    async function call(name, args) {
      const input = ptc ? { description: 'Check DSH Work', code: 'inspect(JSON.stringify(await tools.' + name + '(' + JSON.stringify(args) + ')))' } : args
      const { results } = await ctx.tools.execute({ agent, signal, calls: [
        { type: 'tool-call', id: randomUUID(), name: ptc ? 'run_code' : name, arguments: JSON.stringify(input) },
      ] })
      const result = results[0].result
      if (result.isError) throw new Error(name + ': ' + result.error.message)
      lastContent = [...result.content, ...(result.additionalContexts ?? []).flatMap(message => message.content)]
      if (!ptc) return result.value
      const text = result.value.logs.join('')
      return name === 'skill' ? text : JSON.parse(text)
    }
    const action = (name, args) => call('vulcan_skills_call', { operation: 'call', skill: 'vulcan-work', action: name, arguments: args })
    const wait = async expected => {
      const deadline = Date.now() + 8000
      do {
        const skills = await ctx.skills.list({ scope: agent, cwd, signal })
        assert.equal(skills.some(item => item.provider === 'dsh-office' && item.name === 'office'), !noOffice)
        if (skills.some(item => item.name === 'vulcan-work') === expected) return
        await delay(100)
      } while (Date.now() < deadline)
      assert.fail('Work registration did not update')
    }
    try {
      await wait(true)
      const path = at('office.xlsx')
      const original = readFileSync(path)
      const describe = options => call('vulcan_skills_call', { operation: 'describe', skill: 'vulcan-work', ...options })
      const single = await describe({ action: 'document_inspect' })
      assert.equal(single.action, 'document_inspect')
      assert.equal(single.parameters.type, 'object')
      const wanted = ['docx_edit', 'xlsx_edit', 'pptx_edit']
      const batch = await describe({ actions: wanted })
      assert.deepEqual(batch.actions.map(item => item.action), wanted)
      const group = await describe({ group: 'document' })
      assert(group.actions.every(item => item.action.startsWith('document_')))
      assert(group.actions.some(item => item.action === 'document_render'))
      assert(group.actions.some(item => item.action === 'document_readback'))
      if (!ptc) {
        const scenario = ['docx_read_blocks', 'docx_list_comments', 'xlsx_list_sheets', 'xlsx_read_range',
          'pptx_extract_text', 'pdf_inspect', 'pdf_extract_text', 'pdf_ocr_pages', 'docx_replace_text',
          'docx_append_paragraphs', 'xlsx_write_cells', 'xlsx_recalculate', 'pptx_replace_text',
          'pptx_append_slides', 'pptx_export_preview', 'pdf_compose']
        const combined = await describe({ actions: scenario })
        assert.deepEqual(combined.actions.map(item => item.action), scenario)
        console.error('Schema batch:', combined.actions.length, 'actions,', Buffer.byteLength(JSON.stringify(combined)), 'bytes')
        await assert.rejects(describe({ actions: ['docx_edit', 'unknown'] }), /not available/)
        await assert.rejects(describe({ action: 'docx_edit', group: 'docx' }))
        await assert.rejects(describe({ actions: ['xlsx_edit', 'xlsx_edit'] }))
        await assert.rejects(call('vulcan_skills_call', { operation: 'describe', actions: ['xlsx_edit'] }), /"skill"/)
      }
      if (!ptc && !noOffice) {
        const first = await create()
        try {
          const loadOffice = async () => {
            const { results } = await ctx.tools.execute({ agent: first.agent, signal, calls: [
              { type: 'tool-call', id: randomUUID(), name: 'skill', arguments: JSON.stringify({ name: 'office' }) },
            ] })
            const { value, content } = results[0].result
            assert.equal(value?.provider, 'dsh-office')
            return content.some(block => block.type === 'text' && block.text.includes('vulcan-work'))
          }
          assert(await loadOffice(), 'Work should be discoverable when Office is loaded first')
          assert(!await loadOffice(), 'Work should not be suggested twice')
        } finally { await first.dispose() }
      }
      const inventory = await action('document_inspect', { path })
      assert(inventory.sheets.some(sheet => sheet.visibility === 'hidden'))
      const inventoryCopy = at(preset + '-inventory.xlsx')
      copyFileSync(path, inventoryCopy)
      const paths = [path, inventoryCopy]
      const mapped = await action('xlsx_list_sheets', { paths })
      assert.deepEqual(mapped.workbooks.map(book => book.path), paths)
      for (const book of mapped.workbooks) {
        assert.deepEqual(book.sheets.map(sheet => sheet.name), inventory.sheets.map(sheet => sheet.name))
      }
      if (!ptc) await assert.rejects(action('xlsx_list_sheets', { paths, path }))
      const edited = at(preset + '-edited.docx')
      await action('docx_edit', { path: at('office.docx'), output_path: edited,
        replacements: [{ block: 2, find: 'Review', replacement: 'Approved', expected_matches: 1 }],
        paragraphs: [{ text: 'Confirmed' }] })
      const summary = await action('document_inspect', { path: edited })
      assert.equal(summary.comment_count, 1)
      assert(summary.blocks.some(block => block.preview.includes('Approved')))
      const read = input => action('xlsx_read_range', { path: input, sheet: 'Data', range: 'C1:D1' })
      assert.equal((await read(path)).cells.find(cell => cell.address === 'C1').cached_value, 42)
      const selected = await action('xlsx_read_ranges', { path, ranges: [
        { sheet: 'Data', range: 'C1:D1' }, { sheet: 'Hidden', range: 'A1' }, { sheet: 'Data', range: 'C1' },
      ] })
      assert.deepEqual(selected.ranges.map(item => item.sheet), ['Data', 'Hidden', 'Data'])
      assert.deepEqual(selected.ranges.at(-1).cells, selected.ranges[0].cells.filter(cell => cell.address === 'C1'))
      assert.equal(selected.ranges[0].cells.find(cell => cell.address === 'C1').cached_value, 42)
      const wide = await action('xlsx_read_ranges', { path, ranges: [
        { sheet: 'Data', range: 'A1:F20' }, { sheet: 'Hidden', range: 'A1:F10' },
      ] })
      assert.deepEqual(wide.ranges.map(r => r.cells.length), [120, 60])
      assert.equal(wide.ranges[0].cells.at(-1).address, 'F20')
      const merge = { sources: [{ path: at('office.pdf') }], intermediate: true }
      if (!ptc) {
        await assert.rejects(action('pdf_compose', { ...merge, output_path: at('conflict.pdf') }))
        assert(!existsSync(at('conflict.pdf')))
      }
      const staged = await action('pdf_compose', merge)
      assert.equal(staged.intermediate, true)
      assert(!Object.hasOwn(staged, 'stage_identity'))
      assert(existsSync(staged.output_path))
      const fill = { path: staged.output_path, fields: [{ name: 'Department', value: 'Finance' }] }
      if (!ptc) {
        await assert.rejects(action('pdf_fill_form', { ...fill, output_path: at('office.pdf') }), /already exists/)
        assert(existsSync(staged.output_path))
      }
      const saved = await action('pdf_fill_form', { ...fill, output_path: at(preset + '-stage-final.pdf') })
      assert.equal(saved.intermediate_removed, true)
      assert(!existsSync(staged.output_path))
      assert(existsSync(saved.output_path))
      const mixed = await action('document_readback', { files: [
        { path: edited }, { path, ranges: [{ sheet: 'Data', range: 'C1' }] },
        { path: saved.output_path, include_values: true, start_page: 1, end_page: 1 },
        { path: at('office.pdf') }, { path: at('unavailable.docx') },
      ] })
      assert.equal(mixed.failed, 1)
      const blocks = mixed.results.find(item => item.path === edited).data.blocks
      assert(blocks.some(block => block.text.includes('Approved')))
      const table = blocks.find(block => block.kind === 'table')
      assert(table.row_count > 0 && table.cells_per_row > 0)
      assert.equal(mixed.results.find(item => item.path === path).data.ranges[0].cells[0].cached_value, 42)
      const form = mixed.results.find(item => item.path === saved.output_path).data
      assert.equal(form.page_count, 1)
      const department = form.fields.find(field => field.name === 'Department')
      assert.equal(department.value, 'Finance')
      assert.equal(department.read_only, false)
      assert(form.pages.some(page => page.page === 1 && page.text.includes('Vulcan Work')))
      assert(!Object.hasOwn(mixed.results.find(item => item.path === at('office.pdf')).data.fields[0], 'value'))
      assert(mixed.results.find(item => item.path === at('unavailable.docx')).error)
      assert(!ctx.tools.getRegistration('document_convert', agent))
      await call('skill', { name: 'vulcan-work' })
      if (noOffice) {
        const doc = at('basic.docx')
        await action('docx_append_paragraphs', { paragraphs: [{ text: 'Local document' }], output_path: doc })
        const saved = await action('docx_read_blocks', { path: doc })
        assert(saved.blocks.some(block => block.text === 'Local document'))
        const copy = at('copy.xlsx')
        await assert.rejects(action('xlsx_recalculate', { path, output_path: copy }), /Office tools are unavailable/)
        assert(!existsSync(copy))
        assert.equal((await read(path)).cells.find(cell => cell.address === 'C1').cached_value, 42)
        await store.uninstall(id)
        await wait(false)
        return
      }
      assert(ctx.tools.getRegistration('document_recalculate', agent), 'Office was not activated')
      const output = at(preset + '.xlsx')
      const receipt = await action('xlsx_recalculate', { path, output_path: output })
      assert.equal(receipt.recalculated_by, 'document_recalculate')
      const change = await action('xlsx_edit', { path, intermediate: true, sheets: [
        { sheet: 'Data', cells: [{ address: 'B1', value: 100 }] },
        { sheet: 'Hidden', cells: [{ address: 'A2', value: 101 }] },
      ] })
      const recalculated = at(preset + '-calculated.xlsx')
      assert(existsSync(change.output_path))
      assert(!Object.hasOwn(change, 'stage_identity'))
      const calculated = ptc
        ? await action('document_recalculate', { path: change.output_path, format: 'xlsx', output_path: recalculated })
        : await action('xlsx_recalculate', { path: change.output_path, output_path: recalculated })
      assert.equal(calculated.intermediate_removed, true)
      assert(!existsSync(change.output_path))
      assert.equal(calculated.output_path, recalculated)
      const before = await read(path)
      const after = await read(recalculated)
      for (const [address, expected] of [['C1', 700], ['D1', 101]]) {
        const cell = after.cells.find(cell => cell.address === address)
        assert.equal(cell.cached_value, expected)
        assert.equal(cell.formula, before.cells.find(original => original.address === address).formula)
      }
      assert.equal((await read(output)).cells.find(cell => cell.address === 'D1').cached_value, 7)
      assert.deepEqual(readFileSync(path), original)
      const deck = at(preset + '.pptx')
      await action('pptx_create', { style: 'report', slides: [{ title: 'Work', body: ['Test handoff'] }], output_path: deck })
      const editedDeck = at(preset + '-batch.pptx')
      await action('pptx_edit', { path: deck, output_path: editedDeck,
        replacements: [{ slide: 1, find: 'Test handoff', replacement: 'Done', expected_matches: 1 }],
        style: 'report', append_slides: [{ title: 'Final', body: ['Validated'] }] })
      const singleSlide = at(preset + '-single.pptx')
      await action('pptx_remove_slides', { path: editedDeck, output_path: singleSlide, slides: [1] })
      assert.equal((await action('document_inspect', { path: singleSlide })).slide_count, 1)
      const filled = at(preset + '-form.pdf')
      await action('pdf_fill_form', { path: at('office.pdf'), output_path: filled, fields: [{ name: 'Department', value: 'Finance' }] })
      const fields = await action('pdf_inspect', { path: filled, include_values: true })
      assert(fields.fields.some(field => field.name === 'Department' && field.value === 'Finance'))
      const combined = at(preset + '-combined.pdf')
      const merged = await action('pdf_compose', {
        sources: [{ path: filled }, { path: at('office.pdf') }], output_path: combined, include_values: true,
      })
      assert.equal(merged.field_map.find(item => item.source === 1).value, 'Finance')
      const forms = await action('pdf_inspect', { path: combined, include_values: true })
      assert.equal(forms.field_count, 2)
      const first = forms.fields.find(field => field.value === 'Finance')
      const second = forms.fields.find(field => field.value === null)
      assert(first && second && first.name !== second.name)
      const updated = at(preset + '-updated.pdf')
      await action('pdf_fill_form', { path: combined, output_path: updated, fields: [{ name: second.name, value: 'HR' }] })
      const checked = await action('pdf_inspect', { path: updated, include_values: true })
      assert.equal(checked.fields.find(field => field.name === first.name)?.value, 'Finance')
      assert.equal(checked.fields.find(field => field.name === second.name)?.value, 'HR')
      const preview = at(preset + '.pdf')
      const render = () => action('pptx_export_preview', { path: deck, output_path: preview })
      if (!ptc) {
        deny = true
        await assert.rejects(render(), /work-probe-denial/)
        assert(!existsSync(preview))
        deny = false
      }
      await render()
      const result = await action('pdf_extract_text', { path: preview, start_page: 1, end_page: 1 })
      assert.match(result.pages[0].text, /Test handoff/)
      if (process.platform === 'win32' && !ptc) {
        const scan = await action('pdf_ocr_pages', { path: at('scan.pdf'), start_page: 1, end_page: 1, language: 'chi_sim' })
        assert(scan.pages[0].text.replaceAll(' ', '').includes('82753'))
      }
      const converted = at(preset + '-converted.pdf')
      const conversion = await describe({ action: 'document_convert' })
      assert(!Object.hasOwn(conversion.parameters.properties, 'input'))
      if (!ptc) {
        await assert.rejects(action('document_convert', { input: edited, format: 'pdf' }), /required/)
        assert(!existsSync(converted))
      }
      const pdf = await action('document_convert', { path: edited, format: 'pdf', output_path: converted })
      assert.equal(pdf.output_path, converted)
      assert(Array.isArray(pdf.missing_fonts))
      assert((await action('document_inspect', { path: converted })).pages.some(page => page.has_text))
      const finals = await action('document_readback', { files: [
        { path: updated, include_values: true }, { path: converted, start_page: 1, end_page: 1 },
        { path: recalculated, ranges: [{ sheet: 'Data', range: 'C1:D1' }] },
      ] })
      assert.equal(finals.failed, 0)
      const data = new Map(finals.results.map(item => [item.path, item.data]))
      assert.deepEqual(data.get(updated), checked)
      assert(data.get(converted).pages[0].text.trim().length)
      assert.deepEqual(data.get(recalculated).ranges[0], after)
      const images = await action('document_render', { path: editedDeck, output_dir: cwd, dpi: 72 })
      assert.equal(images.images.length, 2)
      assert(Array.isArray(images.missing_fonts))
      for (const image of images.images) assert.equal(readFileSync(image.output_path).subarray(1, 4).toString(), 'PNG')
      assert.equal(lastContent.filter(block => block.type === 'image').length, images.images.length)
      if (!ptc) {
        const sales = at('sales.xlsx')
        const finalSales = at('totals.xlsx')
        const values = [['Month', 'Sales', 'Cost', 'Profit'], ['Jan', 12800, 9600, '=B2-C2'],
          ['Feb', 10500, 10500, '=B3-C3'], ['Mar', 9100, 9800, '=B4-C4'],
          ['Total', '=SUM(B2:B4)', '=SUM(C2:C4)', '=SUM(D2:D4)']]
        const cells = values.flatMap((row, i) => row.map((value, j) => ({
          address: 'ABCD'[j] + (i + 1), [String(value).startsWith('=') ? 'formula' : 'value']: value,
        })))
        await action('xlsx_write_cells', { output_path: sales, sheet: 'Sales', cells, style: 'report',
          header_row: 1, total_row: 5, column_formats: { B: 'integer', C: 'integer', D: 'integer' } })
        await action('document_recalculate', { path: sales, output_path: finalSales, format: 'xlsx' })
        const totals = await action('xlsx_read_range', { path: finalSales, sheet: 'Sales', range: 'D5' })
        assert.equal(totals.cells[0].cached_value, 2500)
        await action('document_render', { path: finalSales, sheet: 'Sales', range: 'A1:D5', output_path: at('sales.png') })
        const hidden = at('hidden.pptx')
        await action('pptx_edit', { path: at('office.pptx'), output_path: hidden,
          replacements: [{ slide: 2, find: 'Original first', replacement: 'Summary', expected_matches: 1 }],
          style: 'report', append_slides: [{ title: 'Calculated results', body: ['700', '101'] }, { title: 'OCR', body: ['82753'] }] })
        const overview = await action('document_inspect', { path: hidden })
        assert.equal(overview.slide_count, 4)
        assert(overview.slides.some(slide => slide.has_notes && slide.hidden))
        const exported = at('visible.pdf')
        await action('document_convert', { path: hidden, output_path: exported, format: 'pdf' })
        assert.equal((await action('document_inspect', { path: exported })).page_count, 3)
        console.error('Verified formula caches 700/101, profit 2500 and 4 slides / 3 visible pages')
        const shot = at('screenshot.png')
        const rendered = await action('document_render', { path: recalculated, sheet: 'Data', range: 'A1:D2', output_path: shot })
        assert.equal(rendered.images[0].output_path, shot)
        await assert.rejects(action('document_render', { path: converted, output_path: shot, pages: [1] }), /already exists/)
        const previewOnly = await action('document_render', { path: converted, pages: [1] })
        assert(!previewOnly.images[0].output_path)
        assert(lastContent.some(block => block.type === 'image'))
      }
      assert(!existsSync(store.home + '/environments'))
      await store.setEnabled(id, false)
      await wait(false)
      assert(ctx.tools.getRegistration('document_convert', agent))
      if (ptc) {
        await store.uninstall(id)
        assert.equal((await store.state()).skills[id], undefined)
      } else { await store.setEnabled(id, true); await wait(true) }
      console.error('DSH Work verified in', preset)
    } finally { await dispose() }
  }
  ctx.effect(() => {
    const stop = msg => { if (msg === 'stop-probe') process.emit('SIGINT', 'SIGINT') }
    process.on('message', stop)
    const timer = setTimeout(() => {
      verify('standard').then(() => noOffice || verify('ptc')).then(
        () => process.send({ type: 'work-probe', ok: true }),
        error => process.send({ type: 'work-probe', ok: false, error: error.stack }),
      )
    }, 1000)
    return () => { clearTimeout(timer); process.off('message', stop) }
  })
}
