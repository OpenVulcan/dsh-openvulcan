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

test('readback includes per-file failures and repeats across batch and standalone calls', () => {
  const a = { path: 'a.xlsx', ranges: [{ sheet: 'Data', range: 'A1' }] }
  const b = { ...a, path: 'b.xlsx' }
  const doc = { path: 'out.docx' }
  const events = []
  function add(action, args, text) {
    const callId = String(events.length)
    events.push({ type: 'tool/call', seq: events.length, data: { callId, name: 'vulcan_skills_call',
      arguments: JSON.stringify({ skill: 'vulcan-work', action, arguments: args }) } })
    events.push({ type: 'tool/result', data: { message: { toolCallId: callId, content: [{ text }] } } })
  }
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
    failed: [{ seq: 0, action: 'xlsx_read_ranges' }], unknown: [8],
  })
})
