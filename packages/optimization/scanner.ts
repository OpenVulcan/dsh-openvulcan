import { createHash, type Hash } from 'node:crypto'
import { eventFields, InvalidLog, maxHeaderBytes, parseHeader, safeInteger, SourceReferences, type LogFormat } from './format.ts'
import type { Breakdown, Category, Counts } from './contracts.ts'

const blank = (): Counts => ({
  prompt: 0, assistant: 0, calls: 0, results: 0, reasoning: 0, streams: 0, media: 0, context: 0, catalog: 0, compaction: 0, memory: 0, other: 0,
})

// DSH also uses the user role for runtime injections. Match its history search:
// only source.kind=user is a prompt, including when producers add new kinds.
// DSH 也用用户角色注入上下文。与历史搜索一致，只有 user 来源算作用户输入。
function category(type: string, source: string): Category {
  if (type === 'user/message') {
    switch (source) {
      case 'user': return 'prompt'
      case 'compact-checkpoint': return 'compaction'
      case 'skill-catalog': return 'catalog'
      case 'vulcan-memory':
      case 'vulcan-sqlite-memory': return 'memory'
      default: return 'context'
    }
  }
  if (type === 'assistant/message') return 'assistant'
  if (type === 'assistant/attempt' || type.startsWith('llm/retry')) return 'streams'
  if (type === 'tool/result' || type === 'tool/ptc-dispatch') return 'results'
  if (type.startsWith('tool/')) return 'calls'
  if (type === 'image/offload' || type === 'deliverables/presented') return 'media'
  if (type.startsWith('compaction/')) return 'compaction'
  if (type.startsWith('request/') ||
      type === 'system/message' || type === 'developer/message') return 'context'
  return 'other'
}

// Only follow DSH's envelope. A tool argument named "type" or "content" is opaque.
// 只识别 DSH 事件结构，工具参数里的同名字段不能改变分类。
type Scope = 'record' | 'data' | 'message' | 'source' | 'messageSource' | 'content' | 'block' | 'stream' | 'header' | 'tools' | 'references' | 'range' | 'opaque'
  | 'inserted' | 'messages' | 'embedded' | 'embeddedSource' | 'summary'
  | 'streamEntry' | 'chunk' | 'streamBlock'
  | 'operation' | 'defaults' | 'definition' | 'attachment' | 'dimensions'
function child(parent: Frame, key: string): Scope {
  if (parent.scope === 'record' && key === 'surfaceOp') return 'operation'
  if (parent.scope === 'record' && key === 'sourceEventSeqs') return 'references'
  if (parent.scope === 'references') return 'range'
  if (parent.scope === 'record' && key === 'data') return 'data'
  if (parent.scope === 'data') {
    if (key === 'message') return 'message'
    if (key === 'stream') return 'stream'
    if (key === 'source') return 'source'
    if (key === 'header') return 'header'
    if (key === 'inserted' || key === 'messages') return key
    if (key === 'summary' || key === 'rawOutput') return 'summary'
  }
  if ((parent.scope === 'inserted' || parent.scope === 'messages') && parent.array) return 'embedded'
  if (parent.scope === 'embedded' && key === 'source') return 'embeddedSource'
  if (parent.scope === 'stream' && parent.array) return 'streamEntry'
  if (parent.scope === 'streamEntry' && key === 'chunk') return 'chunk'
  if (parent.scope === 'chunk' && key === 'block') return 'streamBlock'
  if (parent.scope === 'message' && key === 'source') return 'messageSource'
  if (parent.scope === 'header' && key === 'tools') return 'tools'
  if (parent.scope === 'header' && key === 'adapterDefaults') return 'defaults'
  if (parent.scope === 'tools' && parent.array) return 'definition'
  if (parent.scope === 'block' && key === 'attachment') return 'attachment'
  if (parent.scope === 'attachment' && key === 'originalDimensions') return 'dimensions'
  if (parent.scope === 'data' || parent.scope === 'message' || parent.scope === 'embedded') {
    if (key === 'content') return 'content'
  }
  if ((parent.scope === 'content' || parent.scope === 'summary') && parent.array) return 'block'
  return 'opaque'
}

type Expect = 'first' | 'key' | 'colon' | 'value' | 'comma'
interface Frame {
  array: boolean
  scope: Scope
  start: number
  expect: Expect
  key: string
  type: string
  hasSource?: boolean
  blockType?: string
  retired?: boolean
  invalid?: boolean
  flags?: Set<string>
}

// Retain only recognized field names, never arbitrary keys or block contents.
// 只记录校验需要的固定字段名，不能积累任意扩展字段或正文。
function mark(frame: Frame, field: string) {
  (frame.flags ??= new Set()).add(field)
}

function toolChange(type?: string) {
  return type==='tool-addition' || type==='tool-removal'
}

function validSystemBlock(frame: Frame) {
  if (!frame.type || frame.array) return false
  const fields = frame.flags
  switch (frame.type) {
    case 'text': case 'reasoning': return fields?.has('text')
    case 'tool-call': return fields?.has('id') && fields.has('name') && fields.has('arguments')
    case 'image': return fields?.has('attachment')
    default: return true
  }
}

// Keep independent counters for each possible content slot until the type
// is known. Unrelated payloads can use the same keys without being interpreted.
// 事件类型可能后置。各内容位置单独累计，最后只采用该事件声明的位置。
const parts = () => ({calls:0,reasoning:0,media:0,retired:false,toolChanges:false,additions:false,invalidSystem:false})

export { InvalidLog }
function invalid(): never { throw new InvalidLog('Invalid or incomplete session log.') }
const tokenBytes = 1024

// Optional bounded projection for the history editor. Offsets are absolute
// in the decoded log, including the header and the enclosing JSON quotes.
// 历史编辑只接收流式投影，位置按解压后的完整日志字节计算，含文件头和引号。
export interface LogProjection {
  begin(chunk: Buffer, offset: number): void
  string(start: number, end: number, units: number): void
  price(start: number, end: number): void
  stream(start: number, end: number): void
  commit(kind: string, end: number): void
  flush(end: number): void
}

// Count UTF-8 byte offsets, never buffer a complete line (one tool result can
// be larger than the heap). Only small keys, tags, IDs and titles are decoded.
// 仅按字节偏移计数，不缓存整行。单次工具返回也可能超过堆上限。
export class LogScanner {
  private readonly counts = blank()
  private readonly stack: Frame[] = []
  // Leave space to finish a UTF-8 character or a JSON Unicode escape.
  // 多留一个 JSON 转义序列的空间，分段点不截断转义或 UTF-8 字符。
  private readonly token = Buffer.alloc(tokenBytes + 6)
  private callId?: Hash
  private readonly utf8 = new TextDecoder('utf-8', {fatal: true})
  private length = 0
  private string = false
  private escape = false
  private hex = 0
  private atom = ''
  private bytes = 0
  private line = 0
  private rows = 0
  private done = false
  private kind = ''
  private header?: Buffer
  private seeded = false
  private inherited = false
  private readonly fields = new Set<string>()
  private references?: SourceReferences
  private cited = false
  private operation?: 'append' | 'replace'
  private dataObject = false
  private ignorable = false
  private readonly data = new Map<string,string>()
  private readonly message = new Map<string,string>()
  private title?: string
  private label?: string
  private source = ''
  private direct = parts()
  private nested = parts()
  private inbox = parts()
  private summary = parts()
  private argumentStart = 0
  private argumentBytes = 0
  private streamBytes = 0
  private toolBytes = 0

  private valueStart?: number
  private valueUnits = 0
  constructor(private readonly expectedId: string, private readonly format: LogFormat, private readonly projection?: LogProjection) {}

  push(chunk: Buffer) {
    if (!this.rows) {
      const end = chunk.indexOf(10)+1
      const n = end || chunk.length
      if (this.bytes+n > maxHeaderBytes) invalid()
      let line = chunk.subarray(0,n)
      if (!end || this.header) {
        this.header ??= Buffer.allocUnsafe(maxHeaderBytes)
        line.copy(this.header,this.bytes)
        line = this.header.subarray(0,this.bytes+n)
      }
      this.bytes += n
      if (!end) return
      const header = parseHeader(line,this.format.version)
      if (header.id !== this.expectedId) invalid()
      this.seeded = header.isSeeded
      this.header = undefined
      this.line = this.counts.other = this.bytes
      this.rows++
      chunk = chunk.subarray(end)
    }
    this.projection?.begin(chunk,this.bytes)
    try { this.utf8.decode(chunk, {stream:true}) } catch { invalid() }
    // Hot path: skip ordinary string bytes without allocating substrings.
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i]!
      const at = this.bytes++
      if (this.string) {
        if (c < 32) invalid()
        if (this.length>=tokenBytes && !this.hex && !this.escape && c!==34 && (c&0xc0)!==0x80)
          this.capture(false)
        // Same UTF-16 length as JSON.parse(value).length. Count a JSON
        // escape once and a supplementary UTF-8 code point twice.
        // 计量使用解码后的 UTF-16 长度。转义按一个单元，四字节码点按两个。
        if (this.valueStart!==undefined && !this.hex && !this.escape && c!==34 && (c&0xc0)!==0x80)
          this.valueUnits+=c>=0xf0?2:1
        if (this.hex) {
          if (!((c >= 48 && c <= 57) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102))) invalid()
          this.hex--
        } else if (this.escape) {
          this.escape = false
          if (c === 117) this.hex = 4
          else if (!'"\\/bfnrt'.includes(String.fromCharCode(c))) invalid()
        } else if (c === 92) this.escape = true
        else if (c === 34) {
          this.string = false
          if (this.projection && this.valueStart!==undefined) {
            this.projection.string(this.valueStart,this.bytes,this.valueUnits)
            this.valueStart = undefined
            this.valueUnits = 0
          }
          if (this.length >= 0) this.capture(true)
          continue
        }
        if (this.length >= 0) this.token[this.length++] = c
        continue
      }
      if (this.atom) {
        if (c !== 44 && c !== 125 && c !== 93 && c > 32) {
          if (this.atom.length >= 128) invalid()
          this.atom += String.fromCharCode(c)
          continue
        }
        if (!/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(this.atom)) invalid()
        const parent = this.stack.at(-1)!
        if (parent.scope === 'record') {
          if (parent.key === 'seq' && (!safeInteger(Number(this.atom)) || Number(this.atom)!==this.rows-1)) invalid()
          if (parent.key === 'time' && !safeInteger(Number(this.atom))) invalid()
          if (parent.key === 'ignorable') {
            if (this.atom !== 'true') invalid()
            this.ignorable = true
          }
        } else if (parent.scope === 'references' || parent.scope === 'range') {
          this.references!.number(Number(this.atom),parent.scope === 'range')
        } else if (parent.scope==='operation' && (parent.key==='startSeq' || parent.key==='endSeq')) {
          const n = Number(this.atom)
          if (safeInteger(n) && n>=0 && n<this.rows-1) mark(parent,parent.key)
        } else if (parent.scope==='attachment' || parent.scope==='dimensions') {
          const n = Number(this.atom)
          if (safeInteger(n) && ((parent.key==='bytes' && n>=0) ||
              ((parent.key==='width' || parent.key==='height') && n>0))) mark(parent,parent.key)
        } else if (parent.scope==='definition' && parent.key==='deferLoading' && this.atom==='true') {
          mark(parent,'deferred')
        } else if (parent.scope === 'data') {
          if (parent.key==='shadowedTokenCount') this.projection?.price(at-this.atom.length,at)
          if (parent.key==='headerSeq' && safeInteger(Number(this.atom)) && Number(this.atom)>=0 &&
              Number(this.atom)<this.rows-1) this.data.set('headerSeq','earlier')
          if (parent.key==='inherited' && this.atom==='true') this.data.set('inherited','true')
          if ((parent.key==='turn' || parent.key==='step') && safeInteger(Number(this.atom)) && Number(this.atom)>0)
            this.data.set(parent.key,'positive')
        } else if (parent.scope==='message' && parent.key==='isError' && (this.atom==='true' || this.atom==='false')) {
          this.message.set('isError',this.atom)
        }
        this.atom = ''
      }
      if (c === 10) { this.commit(); continue }
      if (c === 32 || c === 9 || c === 13) continue
      const top = this.stack.at(-1)
      // The PTC settlement repeats the call arguments. Keep those bytes with
      // calls even when arguments is a scalar or precedes the event type.
      // 子工具返回也携带原调用参数，单独按调用计数，兼容标量及后置事件类型。
      if (top?.scope==='data' && top.key==='arguments' && top.expect==='comma' && this.argumentStart) {
        this.argumentBytes += at-this.argumentStart
        this.argumentStart = 0
      }
      if (!top) {
        if (this.done || c !== 123) invalid()
        this.open('record',at,false)
      } else if (c === 125 || c === 93) {
        if ((c === 93) !== top.array || (top.expect !== 'first' && top.expect !== 'comma')) invalid()
        this.stack.pop()
        this.close(top,at + 1 - top.start)
      } else if (top.expect === 'comma') {
        if (c !== 44) invalid()
        top.expect = top.array ? 'value' : 'key'
      } else if (top.expect === 'colon') {
        if (c !== 58) invalid()
        top.expect = 'value'
      } else if (!top.array && top.expect !== 'value') {
        if (c !== 34) invalid()
        this.string = true
        this.length = 0
        top.expect = 'colon'
      } else {
        if (top.scope === 'record') {
          if (top.key === 'type' && c !== 34) invalid()
          if ((top.key === 'time' || top.key === 'seq' || top.key === 'ignorable') &&
              (c === 34 || c === 123 || c === 91)) invalid()
          if (top.key === 'data') this.dataObject = c === 123
          if (top.key === 'sourceEventSeqs') {
            if (c !== 91) invalid()
            this.references = new SourceReferences(this.rows-1)
          }
        } else if (top.scope === 'references' || top.scope === 'range') {
          if (c===34 || c===123 || (top.scope==='range' && c===91)) invalid()
        }
        if (top.scope==='data') {
          if (top.key==='headerSeq') this.data.set('headerSeq','invalid')
          if (top.key==='arguments') this.argumentStart = at
          if (top.key==='error') this.data.set('error','present')
          if (top.key==='header' && c===123) this.data.set('header','object')
          if ((top.key==='messages' || top.key==='inserted') && c===91) this.data.set(top.key,'array')
        } else if (top.scope==='header') {
          if (top.key==='system') this.data.set('invalidHeader','true')
          if (top.key==='config' && c===123) this.data.set('config','object')
        } else if (top.scope==='definition' && top.key==='deferLoading') {
          mark(top,'deferLoading')
        } else if (top.scope==='operation' && !['op','startSeq','endSeq'].includes(top.key)) {
          top.invalid = true
        } else if (top.scope==='block') {
          if (top.key==='tool' || (c===34 && (top.key==='text' || top.key==='arguments'))) mark(top,top.key)
        } else if (top.scope==='attachment') {
          if ((top.key==='name' && c!==34) || (top.key==='originalDimensions' && c!==123)) top.invalid = true
        } else if (top.scope==='content' && top.array && c!==123) {
          top.invalid = true
        } else if (top.scope==='message' && top.key==='isError') {
          this.message.set('isError','invalid')
        } else if ((top.scope==='messages' || top.scope==='inserted') && c!==123) {
          this.data.set(top.scope,'invalid')
        }
        if (!top.array && (top.scope === 'message' || top.scope === 'data') && top.key === 'content' && c === 91)
          (top.scope === 'data' ? this.data : this.message).set('content','array')
        top.expect = 'comma'
        if (c === 123 || c === 91) this.open(child(top,top.key),at,c === 91)
        else if (c === 34) {
          this.string = true
          if (this.projection && this.stack[2]?.scope!=='stream') this.valueStart = at
          this.length = (top.scope === 'record' && (top.key === 'type' || top.key==='surfaceOp')) ||
            (top.scope==='operation' && top.key==='op') ||
            (top.scope==='block' && ['toolName','id','name'].includes(top.key)) ||
            (top.scope==='attachment' && (top.key==='attachmentId' || top.key==='mediaType')) ||
            (top.scope==='embedded' && top.key==='role') ||
            (top.key === 'type' && ['block','streamEntry','chunk','streamBlock'].includes(top.scope)) ||
            (top.scope === 'chunk' && top.key==='blockType') ||
            ((top.scope === 'source' || top.scope==='embeddedSource') && top.key === 'kind') ||
            (top.scope === 'messageSource' && ['kind','callId','provider','model'].includes(top.key)) ||
            (top.scope === 'data' && ['id','role','title'].includes(top.key)) ||
            (top.scope === 'message' && ['id','role','toolCallId'].includes(top.key)) ? 0 : -1
        } else this.atom = String.fromCharCode(c)
      }
    }
    this.projection?.flush(this.bytes)
  }

  private open(scope: Scope, start: number, array: boolean) {
    if (this.stack.length >= 256) invalid()
    this.stack.push({scope,start,array,expect:'first',key:'',type:''})
  }

  // Only paired tool IDs need the full string. Hash decoded UTF-16 units so
  // different JSON escapes compare equally even across surrogate boundaries.
  // 仅工具调用配对需要全串比较。按解码后的 UTF-16 单元增量计算摘要。
  private capture(final: boolean) {
    const frame = this.stack.at(-1)!
    const value: string = JSON.parse('"' + this.token.toString('utf8',0,this.length) + '"')
    const paired = frame.expect !== 'colon' &&
      ((frame.scope==='message' && frame.key==='toolCallId') ||
       (frame.scope==='messageSource' && frame.key==='callId'))
    if (paired && value) {
      this.callId ??= createHash('sha256')
      this.callId.update(value,'utf16le')
      this.length = 0
      if (!final) return
      this.take(frame,this.callId.digest('hex'))
      this.callId = undefined
    } else {
      this.take(frame,value)
    }
    this.length = -1
  }

  private take(frame: Frame, value: string) {
    if (frame.expect === 'colon') {
      if (frame.scope === 'record') {
        if (!eventFields.has(value) || this.fields.has(value)) invalid()
        this.fields.add(value)
      }
      frame.key = value
    } else if (frame.key === 'type') frame.type = value
    else if (frame.scope==='record' && frame.key==='surfaceOp' && value==='append') this.operation = 'append'
    else if (frame.scope==='operation' && value==='replace') mark(frame,'op')
    else if (frame.scope==='block' && value) mark(frame,frame.key)
    else if (frame.scope==='attachment') {
      if ((frame.key==='attachmentId' && value) ||
          (frame.key==='mediaType' && ['image/png','image/jpeg','image/webp','image/gif'].includes(value)))
        mark(frame,frame.key)
    }
    else if (frame.scope==='embedded' && value==='developer') frame.invalid = true
    else if (frame.scope==='chunk' && frame.key==='blockType') frame.blockType = value
    else if (frame.scope==='embeddedSource') this.stack.at(-2)!.hasSource = !!value && value!=='plugin'
    else if (frame.scope === 'source') this.source = value
    else if (frame.scope === 'data' && frame.key === 'title') this.label = value
    else if (frame.scope === 'data') this.data.set(frame.key,value)
    else if (frame.scope === 'message' || frame.scope === 'messageSource') this.message.set(frame.key,value)
  }

  private validateMessage() {
    if (this.kind==='request/header' && (!this.data.has('header') || !this.data.has('config') ||
        this.data.has('invalidHeader'))) invalid()
    if (this.kind==='agent/inbox/spliced' && this.data.get('inserted')!=='array') invalid()
    if (this.kind==='session/title-llm-request' && this.data.get('messages')!=='array') invalid()
    if ((this.kind==='assistant/message' || this.kind==='assistant/attempt') && this.data.has('retiredStream')) invalid()
    const role = this.kind === 'user/message' ? 'user' : this.kind === 'assistant/message' ? 'assistant' :
      this.kind === 'tool/result' ? 'tool' : this.kind === 'system/message' ? 'system' :
        this.kind === 'developer/message' ? 'developer' : undefined
    if (!role) {
      if (this.format.knownTypes.has(this.kind) && (this.fields.has('surfaceOp') || this.fields.has('sourceEventSeqs')))
        invalid()
      return
    }
    if (!this.operation || (this.operation==='replace' && !this.cited) ||
        (this.fields.has('sourceEventSeqs') && (!this.cited || role==='assistant'))) invalid()
    const fields = role==='user' ? this.data : this.message
    const blocks = role==='user' ? this.direct : this.nested
    if (role!=='developer' && blocks.toolChanges) invalid()
    if (role==='developer' && (this.message.has('badChange') ||
        (blocks.additions ? this.data.get('headerSeq')!=='earlier' : this.data.has('headerSeq'))))
      invalid()
    const source = role==='user' ? this.source : fields.get('kind')
    if (!fields.get('id') || fields.get('role')!==role || !source || source==='plugin' || !fields.has('content')) invalid()
    if ((role==='developer' || role==='system') && (!this.data.has('turn') || !this.data.has('step'))) invalid()
    if (role==='tool' && (source!=='tool' || !fields.get('callId') ||
        fields.get('isError')==='invalid' || (this.data.has('error') && fields.get('isError')!=='true') ||
        fields.get('callId')!==fields.get('toolCallId'))) invalid()
    if (role==='assistant' && (source!=='model' || !fields.get('provider') || !fields.get('model'))) invalid()
    if (role==='system' && (source!=='system-prompt' || blocks.invalidSystem)) invalid()
  }

  private close(frame: Frame, size: number) {
    if (frame.scope === 'record') {
      this.kind = frame.type
      this.done = true
    } else if (frame.scope === 'range') this.references!.endRange()
    else if (frame.scope === 'references') {
      this.cited = frame.expect!=='first'
      this.references = undefined
    } else if (frame.scope==='operation' && !frame.array && !frame.invalid && frame.flags?.size===3) {
      this.operation = 'replace'
    } else if (frame.scope==='dimensions') {
      if (!frame.flags?.has('width') || !frame.flags.has('height')) this.stack.at(-1)!.invalid = true
    } else if (frame.scope==='attachment') {
      if (!frame.invalid && frame.flags?.has('attachmentId') && frame.flags.has('mediaType') &&
          frame.flags.has('bytes') && frame.flags.has('width') && frame.flags.has('height'))
        mark(this.stack.at(-1)!,'attachment')
    } else if (frame.scope==='content' && frame.invalid && this.stack.at(-1)?.scope==='message') {
      this.nested.invalidSystem = true
    } else if (frame.scope==='embedded' && (!frame.hasSource || frame.invalid)) this.data.set(this.stack.at(-1)!.scope,'invalid')
    else if (frame.scope==='streamBlock' && (frame.type==='tool-result' || toolChange(frame.type))) this.stack.at(-1)!.retired = true
    else if (frame.scope==='chunk' && ((frame.type==='block-end' && frame.retired) ||
      (frame.type==='block-start' && (frame.blockType==='tool-result' || toolChange(frame.blockType))))) this.stack.at(-1)!.retired = true
    else if (frame.scope==='streamEntry' && frame.type==='chunk' && frame.retired) this.data.set('retiredStream','true')
    else if (frame.scope === 'stream') {
      this.projection?.stream(frame.start,frame.start+size)
      this.streamBytes += size
    }
    else if (frame.scope === 'tools' && frame.array) {
      if (frame.expect==='first') this.data.set('invalidHeader','true')
      this.toolBytes += size
    } else if ((frame.scope==='defaults' && !frame.array && frame.expect==='first') ||
        (frame.scope==='definition' && frame.flags?.has('deferLoading') && !frame.flags.has('deferred'))) {
      this.data.set('invalidHeader','true')
    }
    else if (frame.scope === 'block') {
      const owner = this.stack.at(-2)?.scope
      if (owner==='embedded' && this.stack.at(-3)?.scope==='messages') {
        if (frame.type==='tool-result' || toolChange(frame.type)) this.data.set('messages','invalid')
        return
      }
      const slot = this.stack.at(-1)?.scope==='summary' ? this.summary :
        owner==='embedded' ? this.inbox : owner==='data' ? this.direct : this.nested
      if (slot===this.nested && !validSystemBlock(frame)) slot.invalidSystem = true
      if (toolChange(frame.type)) {
        slot.toolChanges = true
        if (frame.type==='tool-addition') slot.additions = true
        if (slot===this.nested && (!frame.flags?.has('toolName') ||
            (frame.type==='tool-addition' && frame.flags.has('tool')))) this.message.set('badChange','true')
      }
      if (frame.type === 'tool-result') slot.retired = true
      if (frame.type === 'tool-call') slot.calls += size
      if (frame.type === 'reasoning') slot.reasoning += size
      if (frame.type === 'image' || frame.type === 'file') slot.media += size
    }
  }

  private commit() {
    if (!this.done || !this.kind || this.stack.length || this.kind==='session' ||
        !this.fields.has('seq') || !this.fields.has('time') || !this.fields.has('data') ||
        (!this.ignorable && !this.format.knownTypes.has(this.kind))) invalid()
    this.validateMessage()
    this.projection?.commit(this.kind,this.bytes)
    if (this.kind==='session/end-seed') {
      if (!this.dataObject) invalid()
      if (this.data.has('inherited')) this.inherited = true
    }
    if (this.kind === 'session/title' && this.label) this.title = this.label.slice(0,160)
    const rest = this.format.knownTypes.has(this.kind) ? category(this.kind,this.source) : 'other'
    let size = this.bytes - this.line
    // Child spans never overlap. Attribute the remaining envelope and newline
    // to the containing event, including keys, delimiters and whitespace.
    // 子区间互斥，键、分隔符与换行等剩余字节计入所属事件。
    // The event type may follow its payload. Only message envelopes own
    // content blocks; matching names in third-party events are opaque.
    // 事件类型可能最后才出现，仅对宿主消息的对应内容字段做二次分类。
    const blocks = this.kind==='user/message' || this.kind==='tool/ptc-dispatch' ? this.direct :
      this.kind==='agent/inbox/spliced' ? this.inbox :
      this.kind==='compaction/summary' ? this.summary :
      ['assistant/message','tool/result','developer/message','system/message','team/message/queued'].includes(this.kind)
        ? this.nested : undefined
    if (blocks) {
      if (blocks.retired || ((blocks===this.inbox || blocks===this.summary) && blocks.toolChanges)) invalid()
      for (const part of ['calls','reasoning','media'] as const) {
        this.counts[part] += blocks[part]
        size -= blocks[part]
      }
    }
    if (this.kind === 'tool/ptc-dispatch') {
      this.counts.calls += this.argumentBytes
      size -= this.argumentBytes
    }
    if (this.kind === 'request/header') {
      this.counts.catalog += this.toolBytes
      size -= this.toolBytes
    }
    if (this.kind === 'assistant/message' || this.kind === 'assistant/attempt') {
      this.counts.streams += this.streamBytes
      size -= this.streamBytes
    }
    this.counts[rest] += size
    this.rows++
    this.done = false
    this.fields.clear()
    this.message.clear()
    this.data.clear()
    this.ignorable = false
    this.operation = undefined
    this.cited = false
    this.source = ''
    this.line = this.bytes
    this.label = undefined
    this.direct = parts()
    this.nested = parts()
    this.inbox = parts()
    this.summary = parts()
    this.argumentStart = this.argumentBytes = 0
    this.toolBytes = this.streamBytes = 0
  }

  finish(): Breakdown {
    try { this.utf8.decode() } catch { invalid() }
    if (this.string || this.atom || this.stack.length || this.bytes !== this.line || !this.rows || this.seeded !== this.inherited) invalid()
    return {logical:this.bytes,counts:this.counts,events:this.rows-1,title:this.title}
  }
}
