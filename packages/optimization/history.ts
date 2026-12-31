import { randomUUID } from 'node:crypto'
import type { LogProjection } from './scanner.ts'
import { InvalidLog, safeInteger } from './format.ts'
import type { SlimIssue } from './contracts.ts'

export class EditFailure extends Error {
  constructor(readonly issue: SlimIssue) { super(issue) }
}
export interface Cut { start: number; end: number; value: Buffer; pair?: number }
const minBytes = 512
const maxMetadata = 2 * 1024 * 1024
const maxNodes = 100_000
const maxCuts = 24_000
const argumentsNote = Buffer.from(JSON.stringify('{"_openvulcan":"Historical tool arguments omitted"}'))
const outputNote = Buffer.from(JSON.stringify('[OpenVulcan: historical tool output omitted]'))

type Offset = {start:number;end:number}
type Span = Offset & {units:number}
type Price = Offset & {tokens:number}
// DSH v4's fixed surface estimator rounds each text or argument separately.
// Framing, names and media do not change. Check against the host at replay.
// 宿主对每段文本和工具参数分别向上取整。结构开销不变，回放测试对照真实计量器。
const density=4
const savings=(span:Span,note:Buffer)=>Math.ceil(span.units/density)-Math.ceil(JSON.parse(note.toString()).length/density)
type Block = {type:string;id?:string;name?:string;text?:string;arguments?:string}
type Event = {
  seq:number;type:string;time:number
  surfaceOp?:'append'|{op:string;startSeq:number;endSeq:number}
  sourceEventSeqs?:unknown[]
  data:{
    turn?:number|null;step?:number;compactionId?:string;sourceCommandId?:string;error?:unknown
    shadowedRange?:{start:number;end:number};shadowedSeqs?:number[];summary?:unknown[]
    omittedSeqs?:number[];shadowedTokenCount?:number
    source?:{kind:string;compactionId?:string;sourceCommandId?:string}
    callId?:string;name?:string;arguments?:string
    message?:{content:Block[];toolCallId?:string;isError?:boolean}
  }
}
interface Pair { seq:number; name:string; advertised:Span; issued?:Span }
interface Tool { seq:number; text:Span[]; pair?:Pair; previous?:Tool; pruned?:Price }
interface Window {
  id:string; start:number; turn?:number|null; command?:string
  summary?:number; checkpoint?:number; nodes?:number[]; price?:Price; omitted?:Set<number>
}

function requireLog(value: unknown): asserts value {
  if (!value) throw new InvalidLog('Inconsistent history.')
}

function references(event:Event) {
  const seqs = new Set<number>()
  for (const item of event.sourceEventSeqs ?? []) {
    const [first,last] = Array.isArray(item) ? item : [item,item]
    requireLog(safeInteger(first) && safeInteger(last) && first>=0 && last<event.seq && last>=first)
    if (seqs.size+last-first+1>maxNodes) throw new EditFailure('metadataLimit')
    for (let i=first;i<=last;i++) seqs.add(i)
  }
  return seqs
}

// Project large string values to private byte spans, leaving the original
// buffers on disk. A string or a model stream can span any number of chunks.
// 超长字符串和模型流只记录位置，跨块也不积累其内容。只解析大小受限的事件结构。
export class HistoryIndex implements LogProjection {
  private readonly line = Buffer.allocUnsafe(maxMetadata)
  private readonly prefix = randomUUID()+':'
  private chunk!: Buffer
  private base = 0
  private position = 0
  private length = 0
  private readonly surface:number[] = []
  private readonly tools = new Map<number,Tool>()
  private readonly pairs = new Map<string,Pair>()
  private readonly edits:Cut[] = []
  private pending?:Window
  private prune?:{seq:number;nodes:number[];price:Price}
  private pricePosition?:Offset
  private turn?:number
  private nodes = 0
  private spans = 0
  checkpoint?:number
  calls = 0
  results = 0

  begin(chunk:Buffer,offset:number) {
    this.chunk = chunk
    this.base = this.position = offset
  }

  flush(end:number) {
    // When a string closes in a later chunk, rewind the *logical* length.
    // Only the bounded prefix has ever been copied.
    // 跨块字符串结束时回退逻辑长度，缓冲区只保留有限前缀。
    if (end>this.position && this.length<maxMetadata)
      this.chunk.copy(this.line,this.length,this.position-this.base,end-this.base)
    this.length += end-this.position
    this.position=end
    requireLog(this.length>=0)
  }

  private replace(start:number,end:number,token:string) {
    this.flush(start)
    if (this.length<maxMetadata) this.line.write(token,this.length,'ascii')
    this.length+=token.length
    this.position=end
  }

  string(start:number,end:number,units:number) {
    if (end-start>=minBytes) this.replace(start,end,'"'+this.prefix+start+':'+end+':'+units+'"')
  }

  price(start:number,end:number) {
    requireLog(!this.pricePosition)
    this.pricePosition={start,end}
  }

  stream(start:number,end:number) { this.replace(start,end,'[]') }

  private span(value:unknown):Span|undefined {
    if (typeof value!=='string' || !value.startsWith(this.prefix)) return
    const [start,end,units] = value.slice(this.prefix.length).split(':').map(Number)
    requireLog(safeInteger(start) && safeInteger(end) && safeInteger(units) && start>=0 && end>start && units>0)
    if (++this.spans>maxCuts) throw new EditFailure('metadataLimit')
    return {start,end,units}
  }

  commit(kind:string,end:number) {
    this.flush(end)
    const length=this.length
    this.length=0
    if (length>maxMetadata) throw new EditFailure('metadataLimit')
    const event = JSON.parse(this.line.toString('utf8',0,length)) as Event
    requireLog(event.type===kind)
    const {seq,data,surfaceOp:op} = event
    const position=this.pricePosition
    this.pricePosition=undefined
    if (kind==='turn/start') {
      requireLog(!this.turn && data.turn)
      this.turn=data.turn
    }
    if (kind==='turn/end') {
      requireLog(this.turn && this.turn===data.turn)
      this.turn=undefined
    }
    if (kind==='step/end' || kind==='turn/end') this.pairs.clear()
    if (kind==='compaction/start') {
      requireLog(!this.pending && data.compactionId && !data.compactionId.startsWith(this.prefix) &&
        data.turn===(this.turn ?? null))
      this.pending={id:data.compactionId,start:seq,turn:data.turn,command:data.sourceCommandId}
    }
    if (kind==='compaction/summary' || kind==='compaction/prune') {
      const nodes=data.shadowedSeqs
      const range=data.shadowedRange
      requireLog(range && Array.isArray(nodes) && nodes.length && nodes[0]===range.start && nodes.at(-1)===range.end)
      const i=this.surface.indexOf(range.start)
      requireLog(i>=0 && nodes.every((n,k)=>this.surface[i+k]===n))
      const tokens=data.shadowedTokenCount
      requireLog(position && safeInteger(tokens) && tokens>=0)
      const price={...position,tokens}
      if (kind==='compaction/prune') this.prune={seq,nodes,price}
      else {
        const w=this.pending
        requireLog(w && !w.nodes && w.id===data.compactionId && w.command===data.sourceCommandId &&
          Array.isArray(data.summary) && data.summary.length)
        w.summary=seq
        w.nodes=nodes
        w.price=price
        if (data.omittedSeqs!==undefined) {
          const selected=new Set(nodes)
          requireLog(Array.isArray(data.omittedSeqs) && data.omittedSeqs.every(n=>selected.has(n)))
          w.omitted=new Set(data.omittedSeqs)
        }
      }
    }
    if (kind==='compaction/end') {
      const w=this.pending
      requireLog(w && w.id===data.compactionId && w.turn===data.turn && w.command===data.sourceCommandId)
      if (data.error===undefined) {
        requireLog(w.nodes && w.price && w.checkpoint!==undefined)
        this.accept(w.nodes.filter(n=>!w.omitted?.has(n)),w.price)
        this.checkpoint=w.checkpoint
      }
      this.pending=undefined
    }
    if (kind==='tool/call' && data.callId) {
      const pair = this.pairs.get(this.pairKey(data,data.callId))
      if (pair && data.name===pair.name && !pair.issued) pair.issued=this.span(data.arguments)
    }
    if (op===undefined) return
    if (++this.nodes>maxNodes) throw new EditFailure('metadataLimit')
    let previous:Tool|undefined
    if (op==='append') this.surface.push(seq)
    else {
      requireLog(op.op==='replace')
      const i=this.surface.indexOf(op.startSeq)
      const j=this.surface.indexOf(op.endSeq)
      requireLog(i>=0 && j>=i)
      const removed=this.surface.splice(i,j-i+1,seq)
      const cited=references(event)
      requireLog(removed.every(n=>cited.has(n)))
      if (kind==='user/message' && data.source?.kind==='compact-checkpoint') {
        const w=this.pending
        requireLog(w && w.summary===seq-1 && w.id===data.source.compactionId && w.command===data.source.sourceCommandId &&
          w.nodes?.length===removed.length &&
          removed.every((n,k)=>w.nodes![k]===n) && cited.has(w.start) && cited.has(w.summary))
        w.checkpoint=seq
      } else if (kind==='tool/result' && this.prune?.seq===seq-1 && removed.length===1 &&
          this.prune.nodes.length===1 && this.prune.nodes[0]===removed[0]) {
        previous=this.tools.get(removed[0]!)
        if (previous) previous.pruned=this.prune.price
        this.tools.delete(removed[0]!)
      } else if (kind==='tool/result') return
    }
    if (kind==='assistant/message' && op==='append') {
      for (const block of data.message!.content) {
        if (block?.type!=='tool-call' || !block.id || !block.name) continue
        const advertised=this.span(block.arguments)
        if (advertised) this.pairs.set(this.pairKey(data,block.id),{seq,name:block.name,advertised})
      }
    }
    if (kind==='tool/result' && !data.message!.isError) {
      const text:Span[]=[]
      for (const block of data.message!.content) {
        const span=block?.type==='text' && this.span(block.text)
        if (span) text.push(span)
      }
      const key=this.pairKey(data,data.message!.toolCallId!)
      const pair=op==='append' ? this.pairs.get(key) : undefined
      this.pairs.delete(key)
      if (text.length || pair || previous) this.tools.set(seq,{seq,text,pair,previous})
    }
  }

  private pairKey(data:Event['data'],id:string) {
    return JSON.stringify([data.turn,data.step,id])
  }

  private accept(nodes:number[],summary:Price) {
    // start/end are positions in the folded surface, not a numeric interval.
    // A previous prune can itself be hidden by this completed checkpoint.
    // 只处理实际被完整检查点覆盖的节点，包括已被宿主预裁剪的旧返回。
    const covered=new Set(nodes)
    let delta=0
    const adjust=(price:Price,reduction:number)=>{
      if (!reduction) return
      requireLog(price.tokens>=reduction)
      this.edits.push({start:price.start,end:price.end,value:Buffer.from(String(price.tokens-reduction))})
    }
    for (const seq of nodes) {
      let tool=this.tools.get(seq)
      this.tools.delete(seq)
      while (tool) {
        if (tool.text.length) this.results++
        for (const item of tool.text) this.edits.push({...item,value:outputNote})
        const removed=tool.text.reduce((n,item)=>n+savings(item,outputNote),0)
        if (tool.pruned) adjust(tool.pruned,removed)
        else delta+=removed
        const pair=tool.pair
        if (pair?.issued && covered.has(pair.seq) &&
            pair.advertised.end-pair.advertised.start===pair.issued.end-pair.issued.start) {
          this.calls++
          delta+=savings(pair.advertised,argumentsNote)
          for (const span of [pair.advertised,pair.issued])
            this.edits.push({...span,value:argumentsNote,pair:pair.advertised.start})
        }
        tool=tool.previous
      }
    }
    adjust(summary,delta)
  }

  finish() {
    if (this.pending || this.turn) throw new EditFailure('protectedLog')
    if (this.checkpoint===undefined) throw new EditFailure('noCheckpoint')
    if (!this.edits.length) throw new EditFailure('noSavings')
    this.edits.sort((a,b)=>a.start-b.start)
    let last=0
    for (const cut of this.edits) { requireLog(cut.start>=last); last=cut.end }
    return this.edits
  }
}
