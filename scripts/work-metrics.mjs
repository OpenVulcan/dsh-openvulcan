import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { zstdDecompressSync } from 'node:zlib'

const readers = new Set(['xlsx_read_range', 'xlsx_read_ranges', 'docx_read_blocks', 'docx_list_comments',
  'pdf_extract_text', 'pdf_inspect', 'document_inspect', 'xlsx_list_sheets', 'document_render'])

function readerFor(file) {
  if (file.path.toLowerCase().endsWith('.xlsx')) return 'xlsx_read_ranges'
  if (file.path.toLowerCase().endsWith('.docx')) return 'docx_read_blocks'
  if (file.path.toLowerCase().endsWith('.pdf')) {
    if (!('start_page' in file || 'end_page' in file)) return 'pdf_inspect'
    return 'include_values' in file ? 'document_readback' : 'pdf_extract_text'
  }
}

// Count actual files requested, including each item in a batch. A truncated
// result cannot establish that any individual file was read successfully.
// 按文件统计批量回读。日志结果被截断时，单项状态记为未知。
function readRequests(events, toolErrors = new Set()) {
  const requests = []
  const pending = new Map()
  for (const { type, seq, data } of events) {
    if (type === 'tool/call' && data.name === 'vulcan_skills_call') {
      let args
      try { args = JSON.parse(data.arguments) } catch { continue }
      if (args?.skill !== 'vulcan-work' || (args.operation ?? 'call') !== 'call') continue
      const batch = args.action === 'document_readback'
      if (!batch && !readers.has(args.action)) continue
      const inputs = batch ? args.arguments?.files : [args.arguments]
      if (!Array.isArray(inputs)) continue
      const start = batch ? args.arguments.start_file ?? 1 : 1
      const items = inputs.slice(start - 1).filter(item => item && (!batch || typeof item.path === 'string'))
        .map(input => ({ seq, action: batch ? readerFor(input) : args.action, input }))
      requests.push(...items)
      pending.set(data.callId, { batch, items, seq })
    }
    if (type !== 'tool/result') continue
    const { toolCallId, isError, content } = data.message
    const read = pending.get(toolCallId)
    if (!read) continue
    pending.delete(toolCallId)
    if (isError) toolErrors.add(read.seq)
    if (!read.batch || isError) {
      for (const item of read.items) item.ok = !isError
      continue
    }
    let results
    try { results = JSON.parse(content?.[0]?.text)?.results } catch { continue }
    if (!Array.isArray(results)) continue
    for (const [index, item] of read.items.entries()) {
      const result = results[index]
      if (result?.path !== item.input.path) continue
      if (result.error) item.ok = false
      else if (result.data) item.ok = true
    }
  }
  return requests
}

function countRanges(reads) {
  const seen = new Map()
  const repeats = []
  let attempts = 0
  let successes = 0
  let regions = 0
  for (const { seq, action, input, ok } of reads) {
    if (!['xlsx_read_range', 'xlsx_read_ranges'].includes(action)) continue
    attempts++
    if (!ok) continue
    successes++
    const selections = action === 'xlsx_read_range' ? [input] : input.ranges
    for (const { sheet, range, text_offset = 0 } of selections) {
      regions++
      const [start, end = start] = range.toUpperCase().replaceAll('$', '').split(':')
      const key = JSON.stringify([input.path, sheet, start, end, text_offset])
      if (seen.has(key)) repeats.push({ first: seen.get(key), next: seq })
      else seen.set(key, seq)
    }
  }
  return { attempts, successes, regions, repeats }
}

export function rangeMetrics(events) {
  return countRanges(readRequests(events))
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
  }
  return value
}

// A mixed PDF is one file on failure, but satisfies two independent checks on success.
// 混合回读失败时只计一份文件，成功时分别记录字段和正文，便于识别后续单独补读。
function checksFor({ action, input }) {
  if (action !== 'document_readback') return [{ action, input }]
  const { path, start_page, end_page, include_values } = input
  return [
    { action: 'pdf_inspect', input: { path, include_values } },
    { action: 'pdf_extract_text', input: { path, start_page, end_page } },
  ]
}

export function workMetrics(events) {
  const toolErrors = new Set()
  const reads = readRequests(events, toolErrors)
  const seen = new Map()
  const lastSuccess = new Map()
  const keyFor = ({ action, input }) => JSON.stringify([action, canonical(input)])
  const exactRepeats = []
  const repeatedRenders = []
  const unknown = new Set()
  const failed = []
  for (const read of reads) {
    const { seq, ok } = read
    if (!ok) {
      if (ok === undefined) unknown.add(seq)
      else failed.push(read)
      continue
    }
    for (const check of checksFor(read)) {
      const { action } = check
      const key = keyFor(check)
      lastSuccess.set(key, seq)
      const repeats = action === 'document_render' ? repeatedRenders : exactRepeats
      if (seen.has(key)) repeats.push({ first: seen.get(key), next: seq, action })
      else seen.set(key, seq)
    }
  }
  // A form-only retry cannot recover the text part of a failed mixed request.
  // 仅补查字段不能算作同时恢复了失败的正文请求。
  const failureCounts = {
    toolCalls: toolErrors.size,
    batchItems: failed.filter(read => !toolErrors.has(read.seq)).length,
    unrecovered: failed.filter(read => !checksFor(read).every(check => lastSuccess.get(keyFor(check)) > read.seq)).length,
  }
  return { ...countRanges(reads), exactRepeats, repeatedRenders, failureCounts,
    failed: failed.map(({ seq, action }) => ({ seq, action })), unknown: [...unknown] }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const raw = zstdDecompressSync(readFileSync(process.argv[2])).toString('utf8')
  console.log(JSON.stringify(workMetrics(raw.trim().split('\n').map(JSON.parse))))
}
