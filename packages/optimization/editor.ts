import { randomUUID } from 'node:crypto'
import { link, lstat, mkdtemp, open, rename, rmdir, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Worker } from 'node:worker_threads'
import type { Context } from '@deepseek-ai/cordis'
import { KNOWN_SESSION_EVENT_TYPES, SESSION_FORMAT_VERSION, type SessionId } from '@deepseek-ai/dsh-session'
import { backupName, inventory, jsonlCompression, jsonlRoot, type Artifact } from './inventory.ts'
import { EditFailure } from './history.ts'
import { backup, unchanged, type HistoryWork, type HistoryResult, type Preview } from './history-io.ts'
import type { EditAction, EditReply } from './contracts.ts'
import { revisionOf, workerLimits, type Source } from './reader.ts'
import { reserveRewrite } from '../usage/deletion.ts'

const format={version:SESSION_FORMAT_VERSION,knownTypes:KNOWN_SESSION_EVENT_TYPES}
const workers = async (history:HistoryWork,signal:AbortSignal) => {
  signal.throwIfAborted()
  const worker=new Worker(new URL('./optimization-worker.js',import.meta.url),{
    workerData:{history},execArgv:[],resourceLimits:workerLimits,
  })
  const abort=()=>{void worker.terminate()}
  signal.addEventListener('abort',abort,{once:true})
  try {
    const reply=await new Promise<HistoryResult>((resolve,reject)=>{
      worker.once('message',resolve)
      worker.once('error',reject)
      worker.once('exit',()=>reject(new EditFailure('failed')))
    })
    if ('issue' in reply) throw new EditFailure(reply.issue)
    return reply
  } finally {
    signal.removeEventListener('abort',abort)
    await worker.terminate()
  }
}

// No agent disposal: a Bot, another window or the user may resume that
// conversation without a turn being open. Never edit shared fork history.
// 即使处于空闲状态，其他窗口或 Bot 仍可能复用已加载的会话，不强制释放。
export function protectedHistory(ctx:Context,items:Map<string,Artifact>,skipped:number) {
  const sessions=ctx.get('sessions')
  const blocked=new Set<string>()
  let unknown=!!skipped || !sessions || typeof ctx.sessionPersistence.reserveDeletion!=='function'
  for (const {header} of items.values()) {
    if (!header) { unknown=true;continue }
    if (header.isSeeded || header.origin || header.delegationDepth || header.parentSession) blocked.add(header.id)
    if (header.parentSession) blocked.add(header.parentSession)
  }
  for (const {header} of sessions?.list() ?? []) {
    blocked.add(header.id)
    if (header.parentSession) blocked.add(header.parentSession)
  }
  return (id:string)=>unknown || blocked.has(id)
}

async function syncDirectory(path:string) {
  if (process.platform==='win32') return
  const file=await open(path,'r')
  try {await file.sync()} finally {await file.close()}
}

async function checkBackup(source:Source,path:string) {
  const info=await lstat(path,{bigint:true})
  if (!info.isFile() || info.nlink!==1n || revisionOf(info)!==source.backupRevision) throw new EditFailure('badBackup')
}

interface Confirmation { key:string; preview:Preview }
const maxPreviews=32
export class HistoryEditor {
  private readonly pending=new Map<string,Confirmation>()
  constructor(private readonly ctx:Context,private readonly run=workers) {}

  async edit(action:EditAction,input:unknown,sources:Map<string,Source>,signal:AbortSignal):Promise<EditReply> {
    if (typeof input!=='string') return {issue:'changed'}
    const approved=action==='applySlim' ? this.pending.get(input) : undefined
    if (action==='applySlim' && !this.pending.delete(input)) return {issue:'changed'}
    const key=approved?.key ?? input
    const source=sources.get(key)
    if (!source) return {issue:'changed'}
    if (format.version!==4) return {issue:'unsupported'}
    const store=this.ctx.sessionPersistence
    const root=jsonlRoot(store.persistenceId)
    const encoding=jsonlCompression(store)
    if (!root || !encoding) return {issue:'unsupported'}
    const check=async()=>{
      const {items,skippedProjects}=await inventory(root,signal,encoding)
      const current=items.get(source.id)?.source
      if (current?.path!==source.path || current.revision!==source.revision ||
          current.backupRevision!==source.backupRevision) throw new EditFailure('changed')
      if (protectedHistory(this.ctx,items,skippedProjects)(source.id)) throw new EditFailure('protectedLog')
      signal.throwIfAborted()
    }
    try {
      if (!!source.backupRevision!==(action==='restoreSlim' || action==='forgetSlim')) return {issue:'changed'}
      if (action==='previewSlim') {
        const result=await this.run({source,format},signal)
        if (!('preview' in result)) return {issue:'failed'}
        await unchanged(source)
        const {before,after,logicalSaved,calls,results,checkpoint}=result.preview
        const ticket=randomUUID()
        if (this.pending.size>=maxPreviews) this.pending.delete(this.pending.keys().next().value!)
        this.pending.set(ticket,{key,preview:result.preview})
        return {ticket,preview:{before,after,logicalSaved,calls,results,checkpoint}}
      }
      await check()
      const id=source.id as SessionId
      // The JSONL reservation takes both the in-process claim and the kernel
      // writer lease. Never call delete or publish a session deletion event.
      // 借用宿主的进程内占用和跨进程写锁，只调用 release，不发送删除事件。
      const reservation=await reserveRewrite(store,id,signal).catch(()=>{throw new EditFailure('busy')})
      try {
        if ((await store.stat(id))?.revision!==source.revision) throw new EditFailure('changed')
        await unchanged(source)
        const dir=dirname(source.path)
        const original=join(dir,backupName)
        if (source.backupRevision) await checkBackup(source,original)
        if (action==='forgetSlim') {
          await check()
          await checkBackup(source,original)
          signal.throwIfAborted()
          await unlink(original)
          await syncDirectory(dir)
        } else {
          const temp=await mkdtemp(join(dir,'.ov-'))
          const target=join(temp,source.path.endsWith('.zstd')?'new.zstd':'new')
          const copy=join(temp,'original')
          try {
            const result=await this.run({source,format,target,restore:action==='restoreSlim'?original:undefined},signal)
            if (!result.stagedRevision) throw new EditFailure('changed')
            const staged={...source,path:target,revision:result.stagedRevision}
            if (action==='applySlim') {
              const preview=approved!.preview
              if (!('preview' in result) || preview.original!==result.preview.original || preview.compact!==result.preview.compact)
                throw new EditFailure('changed')
              const handle=await open(copy,'wx',0o600)
              try { await backup(handle,source,preview,signal) } finally { await handle.close() }
            } else if (!('restored' in result)) throw new EditFailure('badBackup')
            await check()
            await unchanged(source)
            await unchanged(staged)
            signal.throwIfAborted()
            if (action==='applySlim') {
              // From here finish publication even if the page closes. Undo only
              // the backup we just created if the atomic replacement fails.
              // 开始提交后即使页面关闭也要完成。替换失败时仅撤回本次创建的备份。
              const created=await lstat(copy,{bigint:true})
              await link(copy,original)
              try {
                await unlink(copy)
                await syncDirectory(dir)
                const saved=await lstat(original,{bigint:true})
                if (!saved.isFile() || saved.nlink!==1n || created.dev!==saved.dev || created.ino!==saved.ino ||
                    created.size!==saved.size || created.mtimeNs!==saved.mtimeNs) throw new EditFailure('badBackup')
                await unchanged(staged)
                await unchanged(source)
                await rename(target,source.path)
              } catch (error) {
                const published=await lstat(original,{bigint:true})
                if (created.dev===published.dev && created.ino===published.ino) await unlink(original)
                throw error
              }
            } else {
              await checkBackup(source,original)
              await unchanged(staged)
              await unchanged(source)
              await rename(target,source.path)
            }
            await syncDirectory(dir)
            if (action==='restoreSlim') {
              await checkBackup(source,original)
              await unlink(original)
              await syncDirectory(dir)
            }
          } finally {
            await unlink(copy).catch(()=>{})
            await unlink(target).catch(()=>{})
            await rmdir(temp).catch(()=>{})
          }
        }
        sources.delete(key)
        return {done:true}
      } finally {await reservation.release()}
    } catch(error) {
      return {issue:signal.aborted?'cancelled':error instanceof EditFailure?error.issue:'writeFailed'}
    }
  }
}
