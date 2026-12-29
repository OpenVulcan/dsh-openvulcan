import assert from 'node:assert/strict'
import test from 'node:test'
import { rangeMetrics, workMetrics } from '../scripts/work-metrics.mjs'

test('reports a repeated selection inside a different batch without conflating files, offsets or failures', () => {
  const events = []
  const add = (path, selections, isError = false) => {
    const callId = String(events.length)
    const batch = Array.isArray(selections)
    const args = { skill: 'vulcan-work', action: batch ? 'xlsx_read_ranges' : 'xlsx_read_range',
      arguments: batch ? { path, ranges: selections } : { path, ...selections } }
    events.push({ type: 'tool/call', seq: events.length, data: { callId, name: 'vulcan_skills_call', arguments: JSON.stringify(args) } })
    events.push({ type: 'tool/result', data: { message: { toolCallId: callId, isError } } })
  }
  const a = { sheet: 'Hidden', range: 'A1' }
  add('a.xlsx', [a], true)
  add('a.xlsx', [a, { sheet: 'Data', range: 'C1:C3' }])
  add('b.xlsx', [a])
  add('a.xlsx', { ...a, text_offset: 12 })
  add('a.xlsx', [{ sheet: 'Data', range: 'A1' }, { ...a, range: '$a$1:A1' }])
  assert.deepEqual(rangeMetrics(events), { attempts: 5, successes: 4, regions: 6, repeats: [{ first: 2, next: 8 }] })
})

function capture(events) {
  return function add(action, args, text) {
    const callId = String(events.length)
    events.push({ type: 'tool/call', seq: events.length, data: { callId, name: 'vulcan_skills_call',
      arguments: JSON.stringify({ skill: 'vulcan-work', action, arguments: args }) } })
    events.push({ type: 'tool/result', data: { message: { toolCallId: callId, content: [{ text }] } } })
  }
}

test('readback includes per-file failures and repeats across batch and standalone calls', () => {
  const a = { path: 'a.xlsx', ranges: [{ sheet: 'Data', range: 'A1' }] }
  const b = { ...a, path: 'b.xlsx' }
  const doc = { path: 'out.docx' }
  const events = []
  const add = capture(events)
  add('document_readback', { files: [a, b, doc] }, JSON.stringify({ results: [
    { path: a.path, data: { ranges: [] } }, { path: b.path, error: 'Unreadable' }, { path: doc.path, data: {} },
  ] }))
  add('xlsx_read_ranges', { ranges: b.ranges, path: b.path })
  add('xlsx_read_range', { path: a.path, ...a.ranges[0] })
  add('docx_read_blocks', doc)
  add('document_readback', { files: [a] }, 'Truncated')
  const page = { path: 'final.pdf', pages: [1], dpi: 110 }
  add('document_render', page)
  add('document_render', { ...page, dpi: 144 })
  add('document_render', page)
  assert.deepEqual(workMetrics(events), {
    attempts: 5, successes: 3, regions: 3, repeats: [{ first: 0, next: 4 }],
    exactRepeats: [{ first: 0, next: 6, action: 'docx_read_blocks' }],
    repeatedRenders: [{ first: 10, next: 14, action: 'document_render' }],
    failureCounts: { toolCalls: 0, batchItems: 1, unrecovered: 0 },
    failed: [{ seq: 0, action: 'xlsx_read_ranges' }], unknown: [8],
  })
})

test('only a successful mixed PDF covers both form and text checks', () => {
  const events = []
  const add = capture(events)
  const path = 'departments.pdf'
  const text = { path, start_page: 1, end_page: 3 }
  const fields = { path, include_values: true }
  const args = { files: [{ ...text, ...fields }] }
  add('document_readback', args, JSON.stringify({ results: [{ path, error: 'Invalid selection' }] }))
  add('document_readback', args, 'Truncated')
  add('document_readback', args, JSON.stringify({ results: [{ path, data: { fields: [], pages: [] } }] }))
  add('pdf_inspect', fields)
  add('pdf_extract_text', text)
  add('pdf_extract_text', { ...text, end_page: 1 })
  add('pdf_inspect', { ...fields, start_field: 101 })
  add('pdf_extract_text', { ...text, path: 'handover.pdf' })
  const metrics = workMetrics(events)
  assert.deepEqual(metrics.failed, [{ seq: 0, action: 'document_readback' }])
  assert.deepEqual(metrics.unknown, [2])
  assert.deepEqual(metrics.failureCounts, { toolCalls: 0, batchItems: 1, unrecovered: 0 })
  assert.deepEqual(metrics.exactRepeats, [
    { first: 4, next: 6, action: 'pdf_inspect' },
    { first: 4, next: 8, action: 'pdf_extract_text' },
  ])
})

test('separates tool errors from item errors and requires both parts of a mixed PDF retry', () => {
  const events = []
  const add = capture(events)
  const path = 'forms.pdf'
  const fields = { path, include_values: true }
  const text = { path, start_page: 1, end_page: 3 }
  const doc = { path: 'out.docx' }
  const files = [doc, { ...fields, ...text }]
  add('document_readback', { files })
  events.at(-1).data.message.isError = true
  add('document_readback', { files }, JSON.stringify({ results: [
    { ...doc, data: { blocks: [] } }, { path, error: 'Rejected' },
  ] }))
  add('document_readback', { files: [fields] }, JSON.stringify({ results: [{ path, data: { fields: [] } }] }))
  add('pdf_extract_text', { ...text, end_page: 1 })
  assert.deepEqual(workMetrics(events).failureCounts, { toolCalls: 1, batchItems: 1, unrecovered: 2 })
  add('pdf_extract_text', text)
  assert.deepEqual(workMetrics(events).failureCounts, { toolCalls: 1, batchItems: 1, unrecovered: 0 })
  add('document_readback', { files, start_file: 2 }, JSON.stringify({ results: [{ path, error: 'Failed again' }] }))
  const metrics = workMetrics(events)
  assert.deepEqual(metrics.unknown, [])
  assert.deepEqual(metrics.failureCounts, { toolCalls: 1, batchItems: 2, unrecovered: 1 })
})
