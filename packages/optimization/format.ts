import { isAbsolute } from 'node:path'
import type { SessionHeader } from '@deepseek-ai/dsh-session'

export class InvalidLog extends Error {}
export const maxHeaderBytes = 256 * 1024

// The host supplies its installed vocabulary once per worker, without loading
// the session store or any of its services in the worker.
// 宿主按批提供已安装版本的事件词表，工作线程不加载会话存储或服务。
export interface LogFormat {
  version: number
  knownTypes: ReadonlySet<string>
}

const headerFields = new Set(['type','version','id','createdAt','cwd','isSeeded','delegationDepth',
  'origin','parentSession','agentPreset'])
export const eventFields = new Set(['type','seq','time','data','ignorable','sourceEventSeqs','surfaceOp'])

export function safeInteger(n: unknown): n is number {
  return Number.isSafeInteger(n) && !Object.is(n,-0)
}

// The DSH codec permits unordered singletons, but requires strict ordering
// across the entire list once a range occurs. Never expand the ranges.
// 单独的序号可乱序；出现区间时整列都必须严格递增。区间只检查端点。
const pageBytes = 4096
const pageBits = pageBytes * 8
const maxReferenceBytes = 8 * 1024 * 1024
export class SourceReferences {
  private readonly pages = new Map<number,Uint8Array>()
  private previous = -1
  private ordered = true
  private ranged = false
  private pair: number[] = []

  constructor(private readonly seq: number) {}

  number(n: number, inRange: boolean) {
    if (!safeInteger(n) || n < 0 || n >= this.seq) throw new InvalidLog()
    if (inRange) {
      if (this.pair.length >= 2) throw new InvalidLog()
      this.pair.push(n)
      return
    }
    if (n <= this.previous) this.ordered = false
    if (this.ranged) {
      if (!this.ordered) throw new InvalidLog()
    } else {
      // Bound duplicate detection independently of row length and sparse IDs.
      // 按实际访问的页分配位图，限制单条事件的去重内存。
      const index = Math.floor(n/pageBits)
      let page = this.pages.get(index)
      if (!page) {
        if (this.pages.size >= maxReferenceBytes/pageBytes) throw new InvalidLog()
        this.pages.set(index,page = new Uint8Array(pageBytes))
      }
      const offset = (n%pageBits) >>> 3
      const mask = 1 << (n%8)
      if (page[offset]! & mask) throw new InvalidLog()
      page[offset] = page[offset]! | mask
    }
    this.previous = n
  }

  endRange() {
    const [start,end] = this.pair
    if (!this.ordered || start===undefined || end===undefined || start<=this.previous || start>end)
      throw new InvalidLog()
    this.pair.length = 0
    this.ranged = true
    this.previous = end
  }
}

// Mirrors the physical header admission in DSH JSONL format.ts, before
// retaining lineage for the empty-session check.
// 与 DSH JSONL 的物理文件头校验保持一致，保留空会话检查需要的关联信息。
export function parseHeader(line: Buffer, expectedVersion: number): SessionHeader {
  if (!line.length || line.length > maxHeaderBytes || line.indexOf(10) !== line.length-1) throw new InvalidLog()
  let header
  try { header = JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(line)) }
  catch { throw new InvalidLog() }
  if (header?.type !== 'session' || header.version !== expectedVersion ||
      Object.keys(header).some(k=>!headerFields.has(k)) ||
      typeof header.id !== 'string' || !header.id || typeof header.isSeeded !== 'boolean' ||
      !safeInteger(header.createdAt) || header.createdAt < 0 ||
      !safeInteger(header.delegationDepth) || header.delegationDepth < 0 ||
      (header.cwd !== undefined && (typeof header.cwd !== 'string' || !isAbsolute(header.cwd))) ||
      (header.origin !== undefined && !['subagent','side','rewind'].includes(header.origin)) ||
      (header.parentSession !== undefined && typeof header.parentSession !== 'string') ||
      (header.agentPreset !== undefined && typeof header.agentPreset !== 'string')) throw new InvalidLog()
  const {type,...fields} = header
  return fields
}

const setupFields = new Map([
  ['permission/preset',['preset']], ['sandbox/mode',['mode']],
  ['approval/policy',['policy']], ['model/selection',['provider','model']],
])

// Strictly recognize DSH's initial settings. Even an ignorable event or a
// title represents data the user did not authorize us to discard.
// 只接受宿主初始设置。即使是可忽略的扩展事件或单独的标题，也不属于空会话。
export function setupEventCount(headerLine: Buffer, body: Buffer): number | undefined {
  const decoder = new TextDecoder('utf-8',{fatal:true,ignoreBOM:true})
  const header = decoder.decode(headerLine)
  if (JSON.stringify(JSON.parse(header))+'\n' !== header) return
  if (!body.length) return 0
  const lines = decoder.decode(body).split('\n')
  if (lines.pop() !== '') return
  return lines.every((line,seq) => {
    const event = JSON.parse(line)
    const fields = setupFields.get(event?.type)
    // Require the writer's round trip so duplicate JSON keys cannot hide content.
    // 拒绝重复键覆盖内容等非宿主写入格式。
    return !!fields && JSON.stringify(event)===line && Object.keys(event).length===4 &&
      event.seq===seq && safeInteger(event.time) && event.time>=0 &&
      event.data && Object.keys(event.data).length===fields.length &&
      fields.every(field=>typeof event.data[field]==='string' && event.data[field].length>0)
  }) ? lines.length : undefined
}
