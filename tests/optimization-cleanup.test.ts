import assert from 'node:assert/strict'
import { appendFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { zstdCompressSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { SESSION_FORMAT_VERSION as version } from '@deepseek-ai/dsh-session'
import { AnalysisService } from '../packages/optimization/service.ts'
import { revisionOf } from '../packages/optimization/reader.ts'

const line = (value: unknown)=>JSON.stringify(value)+'\n'
const setup = [
  {type:'permission/preset',data:{preset:'default'}},
  {type:'sandbox/mode',data:{mode:'workspace-write'}},
  {type:'approval/policy',data:{policy:'on-request'}},
  {type:'model/selection',data:{provider:'test',model:'example'}},
].map((event,seq)=>line({...event,seq,time:1}))
const message = line({type:'user/message',seq:4,time:2,data:{content:'keep'}})

async function fixture(t: TestContext, compression: 'none'|'zstd'='none') {
  const root = await mkdtemp(join(tmpdir(),'ov-cleanup-'))
  const encode = (line: string)=>compression==='none' ? Buffer.from(line) : zstdCompressSync(line)
  const path = (id: string)=>join(root,'_no-cwd',id,'session.v'+version+'.jsonl'+(compression==='zstd'?'.zstd':''))
  const add = async (id: string, events: string[]=setup, extra={})=>{
    const header = {type:'session',version,id,createdAt:1,isSeeded:false,delegationDepth:0,...extra}
    await mkdir(dirname(path(id)),{recursive:true})
    await writeFile(path(id),Buffer.concat([line(header),...events].map(encode)))
  }
  const live: {header:{id:string;parentSession?:string};seq?:number}[] = []
  const deleted: string[] = []
  const released: string[] = []
  const storage = {
    persistenceId:JSON.stringify(['jsonl',root]),config:{root,compression},
    capabilities:()=>({delete:true}),
    stat:async (id:string)=>({revision:revisionOf(await stat(path(id),{bigint:true}))}),
    async reserveDeletion(id:string) {
      if (id==='locked') throw new Error('busy')
      if (id==='race') await appendFile(path(id),encode(message))
      return {delete:async()=>{deleted.push(id)},release:async()=>{released.push(id)}}
    },
  }
  const registry = {
    archivedSessionIds:[] as string[],pinnedSessionIds:[] as string[],
    resolveBySession:(id:string)=>id==='ungrouped'?undefined:{id:'workspace',title:'Project'},
    async deleteSession(id:string) {
      const reservation = await storage.reserveDeletion(id)
      try {
        if (id==='cascade') await storage.reserveDeletion('unexpected')
        if (id==='pinRace') this.pinnedSessionIds.push(id)
        await reservation.delete()
        return [id]
      } finally { await reservation.release() }
    },
  }
  const services: Record<string,unknown> = {
    sessions:{list:()=>live,get:(id:string)=>live.find(s=>s.header.id===id)},
  }
  const ctx = {sessionPersistence:storage,workspaceRegistry:registry,get:(name:string)=>services[name]}
  const service = new AnalysisService(ctx as unknown as ConstructorParameters<typeof AnalysisService>[0])
  t.after(async()=>{
    service.dispose()
    await rm(root,{recursive:true,force:true})
  })
  async function list() {
    const data = await service.request('list',undefined)
    assert.ok('rows' in data)
    return data.rows
  }
  return {root,list,add,path,service,live,registry,deleted,released,storage,services}
}

test('empty cleanup excludes scheduled sessions and checks new bindings again while locked',async t=>{
  const {list,add,services,service,storage,deleted}=await fixture(t)
  await add('paused')
  await add('late')
  const tasks=[{id:'paused',target:{kind:'session',sessionId:'paused'}}]
  services.schedule={catalog:async()=>tasks}
  const rows=await list()
  assert.equal(rows.find(row=>row.id==='paused')?.removable,false)
  const candidate=rows.find(row=>row.id==='late')!
  assert(candidate.removable)
  const reserve=storage.reserveDeletion.bind(storage)
  storage.reserveDeletion=async id=>{
    tasks.push({id:'new',target:{kind:'new_once',sessionId:id}})
    return reserve(id)
  }
  assert.deepEqual(await service.request('removeEmpty',[candidate.key]),{removed:[]})
  assert.deepEqual(deleted,[])
  services.schedule={catalog:async()=>{throw Error('unavailable')}}
  assert((await list()).every(row=>!row.removable))
})

for (const mode of ['none','zstd'] as const) test('only complete setup-only roots qualify for cleanup · '+mode,async t=>{
  const {root,list,add,path,live,registry} = await fixture(t,mode)
  for (const id of ['header','parent','linked','live','pin','sidecar','old']) await add(id,[])
  await add('initialized')
  await add('ungrouped',setup.slice(0,3))
  await add('child',[],{origin:'rewind',parentSession:'parent'})
  await add('seeded',[],{isSeeded:true})
  await add('nested',[],{delegationDepth:1})
  await add('message',[...setup,message])
  await add('title',[line({type:'session/title',seq:0,time:1,data:{title:'keep'}})])
  await add('unknown',[line({type:'plugin:demo/note',seq:0,time:1,data:{},ignorable:true})])
  await add('extra',[line({type:'sandbox/mode',seq:0,time:1,data:{mode:'test',other:'keep'}})])
  await add('truncated',[setup[0]!.slice(0,-1)])
  await add('corrupt',[setup[1]!])
  await add('huge',[line({type:'sandbox/mode',seq:0,time:1,data:{mode:'X'.repeat(1000000)}})])
  await add('duplicate',['{"type":"user/message","type":"sandbox/mode","seq":0,"time":1,"data":{"mode":"test"}}\n'])
  await add('broken')
  await appendFile(path('broken'),Buffer.from([0x28,0xb5,0x2f]))
  await writeFile(join(dirname(path('sidecar')),'draft.txt'),'draft')
  await writeFile(path('old').replace('.v'+version+'.','.v1.'),'')
  live.push({header:{id:'live'}},{header:{id:'live-only',parentSession:'linked'}})
  registry.pinnedSessionIds.push('pin')
  const rows = await list()
  assert.deepEqual(rows.filter(r=>r.removable).map(r=>r.id).sort(),['header','initialized','ungrouped'])
  assert.deepEqual(rows.filter(r=>r.detached).map(r=>r.id),['ungrouped'])
  assert.ok(rows.find(r=>r.id==='pin')?.blank)
  assert.ok(!rows.find(r=>r.id==='message')?.blank)
  assert.ok(!JSON.stringify(rows).includes(JSON.stringify(root).slice(1,-1)))
})

test('an unassigned idle blank releases only its own writer, after confirmation',async t=>{
  const {list,add,service,live,registry,deleted,services} = await fixture(t)
  const controller = new Context()
  t.after(()=>controller.fiber.dispose())
  services.sessionController = {ctx:controller}
  const byId = new Map<string,{session:typeof live[number];status:string}>()
  services.agents = {get:(id:string)=>byId.get(id),turnBoundaryOf:()=>({openTurnStartSeq:null,lastTurn:0})}
  const closed: string[] = []
  for (const id of ['project','ungrouped']) {
    await add(id)
    const session = {header:{id},seq:setup.length}
    live.push(session)
    byId.set(id,{session,status:'idle'})
    controller.effect(()=>()=>{closed.push(id);byId.delete(id);live.splice(live.indexOf(session),1)},'agentLoop.lifecycle('+id+')')
  }
  const rows = await list()
  const target = rows.find(r=>r.id==='ungrouped')!
  const reusable = rows.find(r=>r.id==='project')!
  assert.ok(target.blank && target.detached && target.removable)
  assert.ok(reusable.blank && !reusable.detached && !reusable.removable)
  assert.deepEqual(closed,[])
  const request = ()=>service.request('removeEmpty',[target.key,reusable.key])
  const agent = byId.get('ungrouped')!
  agent.status = 'running'
  assert.deepEqual(await request(),{removed:[]})
  agent.status = 'idle'
  await list()
  agent.session.seq = setup.length+1
  assert.deepEqual(await request(),{removed:[]})
  agent.session.seq = setup.length
  await list()
  const resolve = registry.resolveBySession
  registry.resolveBySession = ()=>({id:'new',title:'New project'})
  assert.deepEqual(await request(),{removed:[]})
  assert.deepEqual(closed,[])
  registry.resolveBySession = resolve
  await list()
  assert.deepEqual(await request(),{removed:[target.key]})
  assert.deepEqual(closed,['ungrouped'])
  assert.deepEqual(deleted,['ungrouped'])
})

test('cleanup revalidates previews and aborts cascades, locked sessions and writes during reservation',async t=>{
  const {list,add,path,service,deleted,registry,storage,released} = await fixture(t)
  const reserve = storage.reserveDeletion
  for (const id of ['changed','archived','race','cascade','pinRace','locked','untouched','ungrouped','project']) await add(id)
  await add('nonempty',[...setup,message])
  const rows = await list()
  const key = (id:string)=>rows.find(r=>r.id===id)!.key
  await appendFile(path('changed'),message)
  registry.archivedSessionIds.push('archived')
  assert.deepEqual(await service.request('removeEmpty',[path('project')]),{issue:'changed'})
  assert.deepEqual(await service.request('removeEmpty',[key('project'),key('project')]),{issue:'changed'})
  const start = await service.request('start',key('project'))
  assert.ok('ticket' in start)
  assert.deepEqual(await service.request('removeEmpty',[key('project')]),{issue:'busy'})
  await service.request('cancel',start.ticket)
  const keys = rows.filter(r=>r.id!=='untouched').map(r=>r.key)
  const result = await service.request('removeEmpty',keys)
  assert.ok('removed' in result && result.removed)
  assert.deepEqual(result.removed.sort(),[key('ungrouped'),key('project')].sort())
  assert.deepEqual(deleted.sort(),['project','ungrouped'])
  assert.ok(released.includes('unexpected') && released.includes('race'))
  assert.equal(storage.reserveDeletion,reserve)
})
