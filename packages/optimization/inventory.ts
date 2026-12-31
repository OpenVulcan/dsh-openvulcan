import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import { promisify } from 'node:util'
import { constants, zstdDecompress } from 'node:zlib'
import { SESSION_FORMAT_VERSION, type SessionHeader } from '@deepseek-ai/dsh-session'
import { ZstdFrames } from './frames.ts'
import { revisionOf, type Source } from './reader.ts'
import { InvalidLog, maxHeaderBytes, parseHeader, setupEventCount } from './format.ts'
import type { SessionRow } from './contracts.ts'

export interface Artifact {
  id: string
  created: number
  disk?: number
  partialDisk?: boolean
  currentDisk?: number
  source?: Source
  header?: SessionHeader
  setupCount?: number
  backup?: number
  unavailable?: SessionRow['unavailable']
}

// DSH stores [backend kind, absolute root] as the stable persistence identity.
// Its JSONL list/stat fully decompress the first frame before validating it.
// Use only the mounted store's root; never accept a client-supplied pathname.
// DSH 的 list/stat 会先完整解压首帧。仅读取宿主存储标识中的绝对根目录。
export function jsonlRoot(identity?: string) {
  if (!identity) return
  let value: unknown
  try { value = JSON.parse(identity) } catch { return }
  if (Array.isArray(value) && value.length === 2 && value[0] === 'jsonl' &&
      typeof value[1] === 'string' && isAbsolute(value[1])) return value[1]
}

// The JSONL backend's public config owns the encoding. Its persistenceId
// identifies only the store, and Cordis normally fills in the zstd default.
// 存储标识只包含类型和目录。压缩方式跟随 JSONL 后端的公开配置和默认值。
export type Compression = 'zstd' | 'none'
export function jsonlCompression(backend: object): Compression | undefined {
  if (!('config' in backend)) return
  const config = backend.config
  if (!config || typeof config!=='object') return
  const mode = 'compression' in config ? config.compression : undefined
  if (mode===undefined || mode==='zstd') return 'zstd'
  if (mode==='none') return 'none'
}

const decompress = promisify(zstdDecompress)
class ChangedLog extends Error {}
const headerBlock = 8192
// DSH's async writer advertises a 2 MiB window even for tiny headers.
// 宿主异步压缩小文件头时也会声明 2 MiB 窗口，需与输出长度分别限额。
const params = {[constants.ZSTD_d_windowLogMax]:21}

// Reuse the first read. Never scan a large log or trust its compressed size
// to prove emptiness. An inconclusive probe does not affect normal analysis.
// 复用首次读取的小块，限制解压量。无法证明为空的日志仍可正常分析。
async function probeSetup(line: Buffer, tail: Buffer, frames?: ZstdFrames) {
  try {
    if (frames) {
      frames.push(tail)
      frames.finish()
      if (tail.length) tail = await decompress(tail,{maxOutputLength:headerBlock,params})
    }
    return setupEventCount(line,tail)
  } catch { return undefined }
}

async function readHeader(path: string, revision: string, signal: AbortSignal, probeSize?: number) {
  signal.throwIfAborted()
  const file = await open(path,'r')
  try {
    if (revisionOf(await file.stat({bigint:true})) !== revision) throw new ChangedLog()
    const frames = path.endsWith('.zstd') ? new ZstdFrames() : undefined
    const blocks: Buffer[] = []
    let length = 0
    while (length < maxHeaderBytes) {
      signal.throwIfAborted()
      const block = Buffer.allocUnsafe(Math.min(headerBlock,maxHeaderBytes-length))
      const {bytesRead} = await file.read(block)
      if (!bytesRead) break
      const chunk = block.subarray(0,bytesRead)
      const end = frames ? frames.push(chunk,true) : chunk.indexOf(10)+1
      blocks.push(end ? chunk.subarray(0,end) : chunk)
      length += end || bytesRead
      if (!end) continue
      signal.throwIfAborted()
      const raw = Buffer.concat(blocks,length)
      const line = frames ? await decompress(raw,{maxOutputLength:maxHeaderBytes,params}) : raw
      const header = parseHeader(line,SESSION_FORMAT_VERSION)
      const setupCount = blocks.length===1 && bytesRead===probeSize && !header.isSeeded &&
        header.delegationDepth===0 && header.origin===undefined && header.parentSession===undefined
        ? await probeSetup(line,chunk.subarray(end),frames) : undefined
      return {header,setupCount}
    }
    throw new InvalidLog()
  } finally {
    // Check after reading so a concurrent append or truncation also supersedes a parse error.
    // 读完再核对版本，避免把读取期间追加或截断的日志误报为损坏。
    try {
      if (revisionOf(await file.stat({bigint:true})) !== revision) throw new ChangedLog()
    } finally { await file.close() }
  }
}

// Mirror DSH JSONL format.ts projectKey/encodeSegment for identity checks only.
// The actual path always comes from directory entries, never from log content.
// 仅用宿主路径编码核验身份，实际文件路径始终取自目录项。
function encode(value: string) {
  return value.replace(/[^a-zA-Z0-9._-]/g,c=>'~'+c.charCodeAt(0).toString(16).toUpperCase().padStart(4,'0'))
}
function projectKey(cwd?: string) {
  if (cwd === undefined) return '_no-cwd'
  const key = encode(cwd.replace(/[\\/:]+/g,'-')).replace(/^-+/,'') || 'root'
  return '--'+key.slice(0,251)+'--'
}

async function inspect(root: string, project: string, folder: string, signal: AbortSignal, mode?: Compression): Promise<Artifact | undefined> {
  const dir = join(root,project,folder)
  const id = folder.replace(/~([0-9A-F]{4})/g,(_,hex)=>String.fromCharCode(parseInt(hex,16)))
  const entry: Artifact = {id,created:0}
  try {
    const files = await readdir(dir,{withFileTypes:true})
    const generations: string[] = []
    let latest: {path:string; version:number} | undefined
    let compressed: boolean | undefined
    for (const file of files) {
      const match = /^session(?:\.v([1-9][0-9]*))?\.jsonl(?:\.zstd)?$/.exec(file.name)
      if (!match) continue
      const version = Number(match[1] ?? 0)
      if (!Number.isSafeInteger(version)) continue
      // A generation using the opposite encoding conflicts even if it is older.
      // 同一会话的历史版本也不能混用两种编码，目录枚举顺序不影响判断。
      const zstd = file.name.endsWith('.zstd')
      if (!file.isFile() || (compressed !== undefined && compressed !== zstd)) throw new InvalidLog()
      compressed = zstd
      const path = join(dir,file.name)
      generations.push(path)
      if (!latest || version > latest.version) latest = {path,version}
    }
    if (!latest) return
    const {path,version} = latest
    signal.throwIfAborted()
    const stat = await lstat(path,{bigint:true})
    const actual = await realpath(path)
    if (!stat.isFile() || relative(path,actual)) throw new InvalidLog()
    // DSH retains earlier generations on migration. Only stat them, never
    // include them in the current revision, worker input or progress limit.
    // 旧版日志仅计文件长度，不参与当前版本的内容分析、缓存与读取进度。
    entry.currentDisk = Number(stat.size)
    entry.disk = entry.currentDisk
    for (const previous of generations) {
      if (previous===path) continue
      signal.throwIfAborted()
      const old = await lstat(previous,{bigint:true}).catch(()=>undefined)
      if (!old?.isFile()) { entry.partialDisk = true; continue }
      entry.disk += Number(old.size)
    }
    if (mode && compressed!==(mode==='zstd')) return {...entry,unavailable:'encoding'}
    if (version !== SESSION_FORMAT_VERSION)
      return {...entry,unavailable:version < SESSION_FORMAT_VERSION ? 'migration' : 'unsupported'}
    const backup = files.find(f=>f.name===backupName)
    let backupRevision:string|undefined
    if (backup) {
      if (!backup.isFile()) throw new InvalidLog()
      const info=await lstat(join(dir,backupName),{bigint:true})
      backupRevision=revisionOf(info)
      entry.backup = Number(info.size)
    }
    const revision = revisionOf(stat)
    // DSH deletes the entire directory. Never include old generations or sidecars.
    // 宿主按目录删除，含有历史版本或其他文件的会话一律保留。
    const single = files.every(f=>f.isFile() && (f.name===basename(path) || f.name==='session.lock'))
    const {header,setupCount} = await readHeader(path,revision,signal,single ? entry.currentDisk : undefined)
    const segment = header.id === '.' || header.id === '..' ? '~002E'.repeat(header.id.length) : encode(header.id)
    const expected = projectKey(header.cwd)
    if (expected !== project || segment !== folder) {
      // DSH accepts case variants only when both names resolve to the same file.
      // 跟随文件系统的大小写规则，仍然只读取枚举到的文件。
      const canonical = await realpath(join(root,expected,segment,basename(path))).catch(error=>{
        if (error.code === 'ENOENT') throw new InvalidLog()
        throw error
      })
      if (canonical !== actual) throw new InvalidLog()
    }
    return {...entry,id:header.id,header,setupCount,created:header.createdAt,source:{path,id:header.id,revision,backupRevision,size:entry.currentDisk}}
  } catch (error) {
    signal.throwIfAborted()
    const code = (error as NodeJS.ErrnoException).code
    return {...entry,unavailable:error instanceof ChangedLog || code === 'ENOENT' ? 'changed' :
      code === 'EACCES' || code === 'EPERM' || code === 'EIO' ? 'failed' : 'invalid'}
  }
}

export const backupName = '.openvulcan-history.bak'

export async function stillEmpty(source: Source, signal: AbortSignal) {
  const folder = dirname(source.path)
  const project = dirname(folder)
  const row = await inspect(dirname(project),basename(project),basename(folder),signal)
  return row?.setupCount!==undefined && row.id===source.id && row.source?.path===source.path &&
    row.source.revision===source.revision
}

export async function inventory(root: string, signal = new AbortController().signal, mode?: Compression) {
  signal.throwIfAborted()
  let skippedProjects = 0
  const results = new Map<string,Artifact>()
  try { root = await realpath(root) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {items:results,skippedProjects}
    throw error
  }
  signal.throwIfAborted()
  for (const project of await readdir(root,{withFileTypes:true})) {
    signal.throwIfAborted()
    if (!project.isDirectory()) continue
    const directory = join(root,project.name)
    let children: import('node:fs').Dirent[]
    try {
      if (project.name !== '_no-cwd' && !/^--.+--$/.test(project.name)) {
        if (project.name.toLowerCase() !== '_no-cwd' ||
            await realpath(join(root,'_no-cwd')) !== await realpath(directory)) continue
      }
      children = await readdir(directory,{withFileTypes:true})
    }
    catch (error) {
      signal.throwIfAborted()
      // DSH ignores vanished directories. Report other unreadable projects
      // without exposing their paths or discarding the healthy ones.
      // 与 DSH 一致跳过已消失的目录。其他读取失败只报告数量，保留正常项目。
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') skippedProjects++
      continue
    }
    let i = 0
    // Bound simultaneous I/O and zstd buffers even with thousands of sessions.
    // 固定并发上限，避免按会话数同时创建解压缓冲。
    async function consume() {
      while (i < children.length) {
        signal.throwIfAborted()
        const folder = children[i++]!
        if (!folder.isDirectory() || folder.name.includes('~deleting-')) continue
        const row = await inspect(root,project.name,folder.name,signal,mode)
        if (!row) continue
        results.set(row.id,results.has(row.id) ? {id:row.id,created:0,unavailable:'invalid'} : row)
      }
    }
    await Promise.all(Array.from({length:Math.min(4,children.length)},consume))
  }
  signal.throwIfAborted()
  return {items:results,skippedProjects}
}
