import type { LogFormat } from './format.ts'
import { relative } from 'node:path'
import { open, lstat, realpath } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { checkedFrames } from './frames.ts'
import { constants, createZstdDecompress } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { LogScanner, InvalidLog, type LogProjection } from './scanner.ts'
import type { Outcome } from './contracts.ts'

export interface Source { path: string; id: string; size: number; revision?: string; backupRevision?:string }

export function revisionOf(s: BigIntStats) {
  return [s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].join(':')
}
const bufferSize = 64 * 1024
export const workerLimits = {maxOldGenerationSizeMb:64}

export function logDecoder() {
  return createZstdDecompress({
    chunkSize:bufferSize, params:{[constants.ZSTD_d_windowLogMax]:26},
  })
}

// A session may have thousands of concatenated zstd frames. Both input and
// output must respect backpressure, including a single very compressible frame.
// 多帧压缩和单个高压缩率大帧均须受背压控制，不能把解压结果堆在内存中。
export async function analyzeFile(source: Source, progress: (bytes: number, logical: number) => void, format: LogFormat): Promise<Outcome> {
  try {
    return await readSnapshot(source, progress, format)
  } catch (error) {
    return {issue:(error as NodeJS.ErrnoException).code === 'ENOENT' ? 'changed' : 'failed'}
  }
}

export async function readSnapshot(source: Source, progress: (bytes: number, logical: number) => void, format: LogFormat, projection?: LogProjection): Promise<Outcome> {
  const {path,id,size,revision} = source
  const before = await lstat(path, {bigint:true})
  if (revision && (revision !== revisionOf(before) || relative(path,await realpath(path)))) return {issue:'changed'}
  if (!before.isFile() || before.size !== BigInt(size)) return {issue:'changed'}
  if (!size) return {issue:'invalid'}
  const file = await open(path, 'r')
  try {
    const same = (s: BigIntStats) => s.isFile() && revisionOf(s) === revisionOf(before)
    if (!same(await file.stat({bigint:true}))) return {issue:'changed'}
    const input = file.createReadStream({autoClose:false, start:0, end:size-1, highWaterMark:bufferSize})
    const scanner = new LogScanner(id,format,projection)
    let last = 0
    let logical = 0
    async function consume(chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        scanner.push(chunk)
        logical += chunk.length
        if (Date.now() - last > 200) {
          last = Date.now()
          progress(input.bytesRead,logical)
        }
      }
    }
    try {
      if (path.endsWith('.zstd')) {
        await pipeline(input,checkedFrames,logDecoder(),consume)
      } else await pipeline(input,consume)
      if (input.bytesRead !== size || !same(await file.stat({bigint:true})) || !same(await lstat(path,{bigint:true})))
        return {issue:'changed'}
      return {result:scanner.finish()}
    } catch (error) {
      if (projection && !(error instanceof InvalidLog)) throw error
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return {issue:'changed'}
      return {issue:error instanceof InvalidLog || code?.startsWith('Z_') || code?.startsWith('ERR_ZSTD') || code?.startsWith('ZSTD_error_') ? 'invalid' : 'failed'}
    }
  } finally { await file.close() }
}
