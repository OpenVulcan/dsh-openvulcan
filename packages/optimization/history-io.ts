import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises'
import { relative } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { constants, createZstdCompress } from 'node:zlib'
import type { LogFormat } from './format.ts'
import { EditFailure, HistoryIndex, type Cut } from './history.ts'
import { checkedFrames } from './frames.ts'
import { logDecoder, readSnapshot, revisionOf, type Source } from './reader.ts'
import { LogScanner } from './scanner.ts'
import type { Savings, SlimIssue } from './contracts.ts'

export interface Preview extends Savings { original:string; compact:string; events:number }
export type HistoryWork = {source:Source; format:LogFormat; target?:string; restore?:string}
export type HistoryResult = {preview:Preview;stagedRevision?:string}|{restored:true;stagedRevision:string}|{issue:SlimIssue}

const digest = ()=>createHash('sha256')
const footerBytes=256
export async function unchanged(source:Source) {
  const stat=await lstat(source.path,{bigint:true})
  if (!stat.isFile() || stat.nlink!==1n || revisionOf(stat)!==source.revision ||
      relative(source.path,await realpath(source.path))) throw new EditFailure('changed')
}

async function write(file:FileHandle,bytes:Buffer) {
  let cursor=0
  while (cursor<bytes.length) {
    const {bytesWritten}=await file.write(bytes,cursor,bytes.length-cursor)
    if (!bytesWritten) throw new EditFailure('writeFailed')
    cursor+=bytesWritten
  }
}

async function* replace(chunks:AsyncIterable<Buffer>,cuts:Cut[]) {
  let index=0,offset=0
  const argumentsByPair=new Map<number,string>()
  let current:ReturnType<typeof digest>|undefined
  for await (const chunk of chunks) {
    let pos=0
    while (pos<chunk.length) {
      const cut=cuts[index]
      if (!cut || cut.start>=offset+chunk.length) {
        yield chunk.subarray(pos)
        break
      }
      if (cut.start>=offset+pos) {
        if (cut.start>offset+pos) yield chunk.subarray(pos,cut.start-offset)
        yield cut.value
      }
      // Compare the two actual argument spans across arbitrary chunk boundaries.
      // 即使参数跨块也要核对两处原始字节，不能将原本不一致的记录改写成一致。
      if (cut.pair!==undefined) {
        current ??= digest()
        current.update(chunk.subarray(Math.max(0,cut.start-offset),cut.end-offset))
        if (cut.end<=offset+chunk.length) {
          const hash=current.digest('hex')
          current=undefined
          if (cut.start===cut.pair) argumentsByPair.set(cut.pair,hash)
          else if (argumentsByPair.get(cut.pair)!==hash) throw new EditFailure('invalid')
          else argumentsByPair.delete(cut.pair)
        }
      }
      pos=cut.end-offset
      if (pos<=chunk.length) index++
    }
    offset+=chunk.length
  }
  if (index!==cuts.length || argumentsByPair.size) throw new EditFailure('changed')
}

// DSH requires an independent header frame. Rotate body frames only after a
// newline, without buffering the whole line or assigning one huge frame to
// the whole session. The compressor's output is consumed with backpressure.
// 首帧仅含文件头，后续帧在完整事件后切分。跨块长行持续流式编码。
async function encode(input:AsyncIterable<Buffer>,sink:(chunks:AsyncIterable<Buffer>)=>Promise<void>) {
  const codec=createZstdCompress({params:{[constants.ZSTD_c_checksumFlag]:1}})
  const done=pipeline(codec,sink)
  void done.catch(()=>{})
  let header=true,bytes=0
  try {
    for await (const chunk of input) {
      let pos=0
      while (pos<chunk.length) {
        const newline=chunk.indexOf(10,pos+(header?0:Math.max(0,256*1024-bytes)))
        const end=newline<0?chunk.length:newline+1
        await new Promise<void>((resolve,reject)=>codec.write(chunk.subarray(pos,end),err=>err?reject(err):resolve()))
        bytes+=end-pos
        pos=end
        if (newline>=0) {
          await new Promise<void>(resolve=>codec.flush(constants.ZSTD_e_end,resolve))
          header=false
          bytes=0
        }
      }
    }
    codec.end()
    await done
  } finally { codec.destroy() }
}

async function compact(source:Source,format:LogFormat,file?:FileHandle):Promise<Preview> {
  const index=new HistoryIndex()
  const scan=await readSnapshot(source,()=>{},format,index)
  if ('issue' in scan) throw new EditFailure(scan.issue)
  const cuts=index.finish()
  const original=digest(),compact=digest()
  let after=0
  const validator=new LogScanner(source.id,format)
  async function* hash(chunks:AsyncIterable<Buffer>) {
    for await (const chunk of chunks) {original.update(chunk);yield chunk}
  }
  async function* rewrite(chunks:AsyncIterable<Buffer>) {
    for await (const piece of replace(chunks,cuts)) {validator.push(piece);yield piece}
  }
  async function sink(chunks:AsyncIterable<Buffer>) {
    for await (const chunk of chunks) {
      after+=chunk.length
      compact.update(chunk)
      if (file) await write(file,chunk)
    }
  }
  const input=createReadStream(source.path,{end:source.size-1})
  if (source.path.endsWith('.zstd')) {
    await pipeline(input,hash,checkedFrames,logDecoder(),rewrite,async chunks=>encode(chunks,sink))
  } else await pipeline(input,hash,rewrite,sink)
  const output=validator.finish()
  const logicalSaved=scan.result.logical-output.logical
  await unchanged(source)
  if (output.events!==scan.result.events || logicalSaved!==cuts.reduce((n,c)=>n+c.end-c.start-c.value.length,0))
    throw new EditFailure('invalid')
  if (after>=source.size) throw new EditFailure('noSavings')
  return {before:source.size,after,logicalSaved,original:original.digest('hex'),compact:compact.digest('hex'),
    results:index.results,calls:index.calls,checkpoint:index.checkpoint!,events:output.events}
}

async function copyBytes(path:string,start:number,size:number,output?:FileHandle,signal?:AbortSignal) {
  const hash=digest()
  let count=0
  if (size) for await (const part of createReadStream(path,{start,end:start+size-1,signal})) {
    count+=part.length
    hash.update(part)
    if (output) await write(output,part)
  }
  if (count!==size) throw new EditFailure('changed')
  return hash.digest('hex')
}

// An original byte copy and a fixed footer bind the restore point to the
// exact compacted prefix. Later append-only turns survive a rollback.
// 备份保存原文件字节，尾部摘要绑定压缩后前缀，恢复时保留后续新追加的回合。
export async function backup(file:FileHandle,source:Source,preview:Preview,signal:AbortSignal) {
  const {original,compact,after}=preview
  if (await copyBytes(source.path,0,source.size,file,signal)!==original) throw new EditFailure('changed')
  const footer=JSON.stringify({v:1,original,compact,after})
  await write(file,Buffer.from(footer.padEnd(footerBytes)))
  await file.sync()
}

async function restore(source:Source,path:string,file:FileHandle) {
  const stat=await lstat(path)
  if (!stat.isFile() || stat.nlink!==1 || stat.size<=footerBytes || relative(path,await realpath(path))) throw new EditFailure('badBackup')
  const size=stat.size-footerBytes
  const footer=Buffer.alloc(footerBytes)
  const handle=await open(path,'r')
  try {
    const read=await handle.read(footer,0,footerBytes,size)
    if (read.bytesRead!==footerBytes) throw new EditFailure('badBackup')
  } finally {await handle.close()}
  let record
  try { record=JSON.parse(footer.toString()) } catch {throw new EditFailure('badBackup')}
  if (record?.v!==1 || !Number.isSafeInteger(record.after) || record.after<=0 || record.after>source.size ||
      await copyBytes(source.path,0,record.after)!==record.compact ||
      await copyBytes(path,0,size,file)!==record.original) throw new EditFailure('badBackup')
  await copyBytes(source.path,record.after,source.size-record.after,file)
  await unchanged(source)
}

// Only the host holding the DSH writer reservation can publish this staged
// file. A worker crash or cancellation can never replace the live log.
// 工作线程只写临时文件。发布由持有宿主写锁的主线程负责。
export async function historyWork({source,format,target,restore:from}:HistoryWork):Promise<HistoryResult> {
  try {
    await unchanged(source)
    if (!target) return {preview:await compact(source,format)}
    const file=await open(target,'wx',0o600)
    let preview:Preview|undefined
    try {
      if (from) await restore(source,from,file)
      else preview=await compact(source,format,file)
      await file.sync()
    } finally {await file.close()}
    const stat=await lstat(target,{bigint:true})
    const stagedRevision=revisionOf(stat)
    const result=await readSnapshot({id:source.id,path:target,size:Number(stat.size),revision:stagedRevision},()=>{},format)
    if ('issue' in result || (preview && result.result.events!==preview.events)) throw new EditFailure('invalid')
    return preview ? {preview,stagedRevision} : {restored:true,stagedRevision}
  } catch (error) {
    return {issue:error instanceof EditFailure ? error.issue : target?'writeFailed':'invalid'}
  }
}
