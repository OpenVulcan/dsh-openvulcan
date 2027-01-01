import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appendFile, mkdir, mkdtemp, readFile, rm, lstat, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib'
import { SESSION_FORMAT_VERSION as version } from '@deepseek-ai/dsh-session'
import { historySample, priceOf } from '../scripts/history-check.mjs'
import { EditFailure } from '../packages/optimization/history.ts'
import { HistoryEditor } from '../packages/optimization/editor.ts'
import { historyWork } from '../packages/optimization/history-io.ts'
import { inventory, backupName } from '../packages/optimization/inventory.ts'
import { revisionOf } from '../packages/optimization/reader.ts'
import { guardDeletion, reserveRewrite } from '../packages/usage/deletion.ts'

const line=x=>JSON.stringify(x)+'\n'
const payload='多字节 " \\ \n'.repeat(320000)
async function fixture(t,mode='none',records=historySample(payload),afterWrite) {
  const root=await mkdtemp(join(tmpdir(),'ov-history-'))
  t.after(()=>rm(root,{recursive:true,force:true}))
  const id='example'
  const dir=join(root,'_no-cwd',id)
  await mkdir(dir,{recursive:true})
  const compressed=mode==='zstd'
  const path=join(dir,'session.v'+version+'.jsonl'+(compressed?'.zstd':''))
  const header={type:'session',version,id,createdAt:1,isSeeded:false,delegationDepth:0}
  const encode=row=>compressed?zstdCompressSync(line(row)):Buffer.from(line(row))
  const original=Buffer.concat([header,...records].map(encode))
  await writeFile(path,original)
  const live=[]
  let held=false,released=0
  const ctx={
    get:name=>name==='sessions'?{list:()=>live}:undefined,
    sessionPersistence:{
      persistenceId:JSON.stringify(['jsonl',root]),config:{compression:mode},
      stat:async()=>({revision:revisionOf(await lstat(path,{bigint:true}))}),
      async reserveDeletion(requested){
        assert.equal(requested,id)
        assert.equal(held,false)
        held=true
        return {release:async()=>{held=false;released++},delete:()=>assert.fail('Must not delete history')}
      },
    },
  }
  const editor=new HistoryEditor(ctx,async work=>{
    assert.equal(held,!!work.target)
    const reply=await historyWork(work)
    if ('issue' in reply) throw new EditFailure(reply.issue)
    if (work.target) await afterWrite?.(work)
    return reply
  })
  const sources=new Map()
  async function refresh(){
    const {items}=await inventory(root,undefined,mode)
    sources.set('key',items.get(id).source)
  }
  await refresh()
  const request=(action,input='key')=>editor.edit(action,input,sources,new AbortController().signal)
  return {id,dir,path,header,encode,original,request,refresh,records,live,ctx,released:()=>released,backup:join(dir,backupName)}
}

for (const mode of ['none','zstd']) test('history preserves non-tool content and restores exact bytes plus later turns · '+mode,async t=>{
  const {request,path,records,original,encode,refresh,released,dir}=await fixture(t,mode)
  const preview=await request('previewSlim')
  assert.equal(preview.preview.calls,1)
  assert.equal(preview.preview.results,1)
  assert.equal((await readdir(dir)).length,1)
  assert.deepEqual(await readFile(path),original)
  assert.deepEqual(await request('applySlim',preview.ticket),{done:true})
  const raw=await readFile(path)
  assert.equal(raw.length,preview.preview.after)
  const rows=(mode==='zstd'?zstdDecompressSync(raw):raw).toString().trimEnd().split('\n').map(x=>JSON.parse(x)).slice(1)
  for (const row of rows) {
    const before=structuredClone(records.find(record=>record.seq===row.seq))
    if (row.type==='tool/result') {
      const output=row.data.message.content.find(b=>b.type==='text')
      assert.ok(output.text.length<512)
      before.data.message.content.find(b=>b.type==='text').text=output.text
    }
    if (row.type==='assistant/message') {
      const args=row.data.message.content.find(b=>b.type==='tool-call').arguments
      assert.ok(args.length<512 && JSON.parse(args))
      before.data.message.content.find(b=>b.type==='tool-call').arguments=args
    }
    if (row.type==='tool/call') before.data.arguments=row.data.arguments
    if (row.type==='compaction/summary')
      before.data.shadowedTokenCount=priceOf(row.data.shadowedSeqs.map(seq=>rows.find(e=>e.seq===seq)))
    assert.deepEqual(row,before)
  }
  const tail=encode({...records.at(-1),seq:records.length,time:records.length+1,
    data:{...records.at(-1).data,id:'new',content:[{type:'text',text:'new message'}]}})
  await appendFile(path,tail)
  await refresh()
  assert.deepEqual(await request('restoreSlim'),{done:true})
  assert.deepEqual(await readFile(path),Buffer.concat([original,tail]))
  assert.equal((await readdir(dir)).length,1)
  assert.equal(released(),2)
})

test('a missing, interrupted, failed, or incorrect summary never licenses cuts',async t=>{
  for (const change of ['none','failed','noEnd','different','missingNode','forgedSource','command','underflow','omitted']) {
    const rows=historySample('p'.repeat(10000))
    const end=rows.find(e=>e.type==='compaction/end')
    const checkpoint=rows.find(e=>e.data.source?.kind==='compact-checkpoint')
    if (change==='none') rows.splice(rows.findIndex(e=>e.type==='compaction/start'))
    if (change==='noEnd') rows.splice(end.seq)
    if (change==='failed') end.data.error='failed'
    if (change==='different') end.data.compactionId='other'
    if (change==='missingNode') rows.find(e=>e.type==='compaction/summary').data.shadowedSeqs.splice(1,1)
    if (change==='forgedSource') checkpoint.sourceEventSeqs.pop()
    if (change==='command') checkpoint.data.source.sourceCommandId='other'
    if (change==='underflow') rows.find(e=>e.type==='compaction/summary').data.shadowedTokenCount=0
    if (change==='omitted') rows.find(e=>e.type==='compaction/summary').data.omittedSeqs=[rows.find(e=>e.type==='tool/result').seq]
    const {request,path,original}=await fixture(t,'none',rows)
    assert.ok((await request('previewSlim')).issue,change)
    assert.deepEqual(await readFile(path),original)
  }
})

test('check paired argument bytes across chunks before replacing them',async t=>{
  const rows=historySample('r'.repeat(1024))
  const advertised=rows.find(e=>e.type==='assistant/message').data.message.content.find(c=>c.type==='tool-call')
  const issued=rows.find(e=>e.type==='tool/call').data
  advertised.arguments=issued.arguments=JSON.stringify({value:'x'.repeat(200000)})
  const summary=rows.find(e=>e.type==='compaction/summary').data
  summary.shadowedTokenCount=priceOf(summary.shadowedSeqs.map(seq=>rows[seq]))
  const same=await fixture(t,'zstd',rows)
  assert.equal((await same.request('previewSlim')).preview.calls,1)
  issued.arguments=issued.arguments.replace(/x"}/,'y"}')
  const other=await fixture(t,'zstd',rows)
  assert.equal((await other.request('previewSlim')).issue,'invalid')
  assert.deepEqual(await readFile(other.path),other.original)
})

test('only covered tools are shortened, including a previous prune, not the retained suffix',async t=>{
  const rows=historySample('earlier'.repeat(2000))
  const offset=rows.findIndex(e=>e.type==='compaction/start')
  const result=rows.find(e=>e.type==='tool/result')
  const prune={type:'compaction/prune',data:{shadowedRange:{start:result.seq,end:result.seq},shadowedSeqs:[result.seq],shadowedTokenCount:priceOf([result])}}
  const replacement=structuredClone(result)
  replacement.surfaceOp={op:'replace',startSeq:result.seq,endSeq:result.seq}
  replacement.sourceEventSeqs=[result.seq]
  replacement.data.message.content=[{type:'text',text:'already pruned'}]
  rows.splice(offset,0,prune,replacement)
  const summary=rows.find(e=>e.type==='compaction/summary')
  const checkpoint=rows.find(e=>e.data.source?.kind==='compact-checkpoint')
  summary.data.shadowedSeqs[summary.data.shadowedSeqs.length-1]=offset+1
  summary.data.shadowedRange.end=offset+1
  checkpoint.surfaceOp.endSeq=offset+1
  checkpoint.sourceEventSeqs=[offset+2,offset+3,...summary.data.shadowedSeqs]
  const extra=structuredClone(result)
  extra.data.message.content=[{type:'text',text:'later'.repeat(1000)}]
  rows.push(extra)
  rows.forEach((e,i)=>{e.seq=i;e.time=i+1})
  summary.data.shadowedTokenCount=priceOf(summary.data.shadowedSeqs.map(seq=>rows[seq]))
  const {request,path}=await fixture(t,'none',rows)
  const {ticket,preview}=await request('previewSlim')
  assert.equal(preview.results,1)
  assert.deepEqual(await request('applySlim',ticket),{done:true})
  assert.ok((await readFile(path,'utf8')).endsWith(line(extra)))
  const out=(await readFile(path,'utf8')).trim().split('\n').map(JSON.parse).slice(1)
  for (const {data} of out.filter(e=>e.type==='compaction/prune'||e.type==='compaction/summary'))
    assert.equal(data.shadowedTokenCount,priceOf(data.shadowedSeqs.map(n=>out.find(e=>e.seq===n))))
})

test('a staged file changed after validation cannot replace the log on compress or restore',async t=>{
  for (const restore of [false,true]) {
    const {request,refresh,dir,path,original,backup}=await fixture(t,'zstd',historySample('a'.repeat(2000)),async work=>{
      if (!!work.restore===restore) await appendFile(work.target,'unexpected')
    })
    const result=await request('applySlim',(await request('previewSlim')).ticket)
    if (!restore) {
      assert.equal(result.issue,'changed')
      assert.deepEqual(await readFile(path),original)
      assert.equal((await readdir(dir)).length,1)
    } else {
      assert.deepEqual(result,{done:true})
      const saved=await readFile(backup)
      const compact=await readFile(path)
      await refresh()
      assert.equal((await request('restoreSlim')).issue,'changed')
      assert.deepEqual(await readFile(backup),saved)
      assert.deepEqual(await readFile(path),compact)
      assert.equal((await readdir(dir)).length,2)
    }
  }
})

test('independent windows keep their own preview tickets and a replay cannot overwrite a later version',async t=>{
  const {request,refresh}=await fixture(t,'none',historySample('a'.repeat(2000)))
  const a=await request('previewSlim')
  const b=await request('previewSlim')
  assert.notEqual(a.ticket,b.ticket)
  assert.equal((await request('applySlim','wrong')).issue,'changed')
  assert.deepEqual(await request('applySlim',a.ticket),{done:true})
  assert.equal((await request('applySlim',a.ticket)).issue,'changed')
  assert.equal((await request('applySlim',b.ticket)).issue,'changed')
  await refresh()
  assert.deepEqual(await request('restoreSlim'),{done:true})
})

test('compression rejects a newly attached side session before swapping files',async t=>{
  let attach
  const {request,path,live,id,original}=await fixture(t,'zstd',historySample('a'.repeat(2000)),async work=>{
    if (work.target) attach()
  })
  attach=()=>live.push({header:{id:'late-side',origin:'side',parentSession:id}})
  const {ticket}=await request('previewSlim')
  assert.equal((await request('applySlim',ticket)).issue,'protectedLog')
  assert.deepEqual(await readFile(path),original)
})

test('rewrite holds the native lock without running full deletion indexing or granting delete',async t=>{
  const {ctx,id,request,refresh,released}=await fixture(t,'zstd',historySample('a'.repeat(2000)))
  const store=ctx.sessionPersistence
  let guarded=0
  const remove=guardDeletion(store,async()=>{guarded++;throw new Error('deletion guard')})
  t.after(remove)
  const lease=await reserveRewrite(store,id,new AbortController().signal)
  assert.equal(lease.delete,undefined)
  await lease.release()
  assert.deepEqual(await request('applySlim',(await request('previewSlim')).ticket),{done:true})
  await refresh()
  assert.deepEqual(await request('restoreSlim'),{done:true})
  assert.equal(guarded,0)
  await assert.rejects(store.reserveDeletion(id),/deletion guard/)
  assert.equal(guarded,1)
  assert.equal(released(),4)
})

test('stale previews, Bot-owned sessions, writer conflicts, and modified backups are rejected',async t=>{
  const {request,path,live,id,refresh,backup,ctx,original}=await fixture(t,'none',historySample('t'.repeat(10000)))
  const preview=()=>request('previewSlim')
  const {ticket}=await preview()
  live.push({header:{id}})
  assert.deepEqual(await request('applySlim',ticket),{issue:'protectedLog'})
  live.pop()
  assert.deepEqual(await request('applySlim',ticket),{issue:'changed'})
  const reserve=ctx.sessionPersistence.reserveDeletion
  ctx.sessionPersistence.reserveDeletion=async()=>{throw new Error('held elsewhere')}
  assert.deepEqual(await request('applySlim',(await preview()).ticket),{issue:'busy'})
  ctx.sessionPersistence.reserveDeletion=reserve
  assert.deepEqual(await readFile(path),original)
  const beforeChange=await preview()
  await appendFile(path,'\n')
  assert.deepEqual(await request('applySlim',beforeChange.ticket),{issue:'changed'})
  await writeFile(path,original)
  await refresh()
  assert.deepEqual(await request('applySlim',(await preview()).ticket),{done:true})
  const compact=await readFile(path)
  await appendFile(backup,'damaged')
  await refresh()
  assert.ok((await request('restoreSlim')).issue)
  assert.deepEqual(await readFile(path),compact)
  assert.deepEqual(await request('forgetSlim'),{done:true})
  assert.deepEqual(await readFile(path),compact)
})
