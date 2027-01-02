import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promptLibrary } from '../packages/skills/prompts.mjs'
import { crewTools } from '../packages/collaboration/assistant/core/cobot-crew-tools.ts'
import { followUpContext, readArchive, isolatedMessages, isolatedRequest, projectRun } from '../packages/collaboration/assistant/core/cobot-followup-context.ts'
import { discover } from '../packages/collaboration/assistant/core/cobot-followup.ts'
import { permitted, filterTools, inSurface, surfaceRequest, restricted } from '../packages/collaboration/tool-access.ts'
import { emptyRole } from '../packages/collaboration/contracts.ts'
import { role } from '../packages/collaboration/board.ts'
import { turnPins } from '../packages/collaboration/assistant/core/bundled-skills.ts'
import { canAssign, roster } from '../packages/collaboration/contracts.ts'
import { CoBotSchedules } from '../packages/collaboration/assistant/core/cobot-schedule.ts'

function catalog() {
  let provider
  const host = [
    { name:'system-doc', source:'bundled', provider:'docs', description:'Document', invocation:{modelInvocable:true} },
    { name:'personal', source:'user-dsh', provider:'local', description:'Guide', invocation:{modelInvocable:false} },
    { name:'project', source:'project-agents', provider:'project', description:'Project', invocation:{modelInvocable:true} },
  ]
  const state = { skills: { legacy: {} } }
  const ctx = { get: key => key === 'openvulcanBotGuideIds' ? agent => agent.ids : undefined, skills: { registerProvider: cb => { provider = cb({ invalidate() {} }) },
    list: () => host.concat(provider.list()), get: name => ({ ...host.find(r=>r.name===name), content:'Body' }) } }
  const lib = promptLibrary(ctx, { mutate: cb => cb(state) }, 'tools')
  lib.sync(state)
  const change = async args => { await lib.change(args); lib.sync(state) }
  return { lib, host, provider, state, change }
}

test('SKILL.md is inert data, atomically enabled and removable without touching the runtime catalog', async () => {
  const {lib,provider,change,state} = catalog()
  const markdown = '---\\nname: report\\ndescription: Read evidence\\ntools: [bash]\\n---\\nReview first.'.replaceAll('\\n','\n')
  await change({action:'installPrompt',markdown})
  const candidate = provider.list().find(row=>row.name==='report')
  assert.equal((await provider.get(candidate)).content, 'Review first.')
  assert.equal(candidate.tools,undefined)
  const opts = {scope:{session:{}, ids:[]}}
  assert(!provider.list(opts).some(row=>row.name==='report'))
  assert.equal(await provider.get(candidate,opts),undefined)
  opts.scope.ids.push('prompt:report')
  assert.equal((await provider.get(candidate,opts)).content,'Review first.')
  await assert.rejects(change({action:'installPrompt',markdown}))
  await assert.rejects(change({action:'installPrompt',markdown:markdown.replace('report','openvulcan-manual')}))
  await assert.rejects(change({action:'uninstall',id:'prompt:openvulcan-manual'}))
  const id = 'prompt:report'
  await change({action:'enabled',id,enabled:false})
  assert.equal(await provider.get(candidate),undefined)
  assert(!lib.guides().some(row=>row.id===id))
  await change({action:'enabled',id,enabled:true})
  assert.equal(lib.body(id,candidate.locator),'Review first.')
  await change({action:'uninstall',id})
  assert.equal(lib.body(id,candidate.locator),undefined)
  assert.deepEqual(state.skills,{legacy:{}})
})

test('DSH source and invocation policies stay separate from an explicit instruction copy',async()=>{
  const {lib,provider,change,host} = catalog()
  const rows = await lib.catalog()
  assert(!rows.some(r=>r.name==='project'))
  const system = rows.find(r=>r.prompt.origin==='system')
  const user = rows.find(r=>r.prompt.origin==='user')
  await assert.rejects(change({action:'enabled',id:user.id,enabled:true}))
  await change({action:'enabled',id:system.id,enabled:true})
  assert(!provider.list().some(r=>r.name===system.name))
  const saved = lib.guides().find(r=>r.id===system.id)
  assert.equal(lib.body(saved.id,saved.version),'Body')
  host.shift()
  assert((await lib.catalog()).find(r=>r.id===system.id).prompt.detached)
  await change({action:'enabled',id:system.id,enabled:false})
  assert(!lib.guides().some(r=>r.id===system.id))
})

test('prompt budget never truncates authorized lookup, pagination or revocation', async () => {
  const guides = Array.from({length:45},(_,i)=>({id:'prompt:g-'+i,name:'guide-'+i,version:'v'+i, description:'A guide '.repeat(20)}))
  const service = { list:()=>guides, body:id=>'Use '+id }
  const memory={ctx:{get:key=>key==='openvulcanAssistantSkills'?service:undefined},active:()=>false}
  const store={skillIds:()=>guides.map(g=>g.id),pinnedSkills:()=>['prompt:g-44']}
  const r=crewTools(memory,store,{room:'bob',bot:{id:'bob'},request:{text:'hello'},projects:{workspaces:()=>[]},
    access:{enabled:()=>[],origins:()=>[]},signal:new AbortController().signal,validate(){},direct:false})
  const tool=r.tools.ovmemory_skill
  assert(r.skills.length<guides.length)
  assert(r.skills.some(s=>s.body==='Use prompt:g-44'))
  const first=await tool.run({action:'list'})
  const second=await tool.run({action:'list',offset:first.nextOffset})
  assert.equal(first.records.length+second.records.length,45)
  assert.equal((await tool.run({action:'read',name:'guide-43'})).body,'Use prompt:g-43')
  service.body=()=>'a'.repeat(5999)+'🔍'+'ok'
  const long = await tool.run({action:'read',name:'guide-43'})
  assert.equal(long.nextOffset,5999)
  assert.equal((await tool.run({action:'read',name:'guide-43',offset:long.nextOffset})).body,'🔍ok')
  assert((await tool.run({action:'read',name:'guide-43',offset:6000})).error)
  service.body=()=>'项目'.repeat(2500)
  const next=crewTools(memory,store,{room:'bob',bot:{id:'bob'},request:{text:'hello'},projects:{workspaces:()=>[]},
    access:{enabled:()=>[],origins:()=>[]},signal:new AbortController().signal,validate(){},direct:false})
  const prefix=next.skills.find(row=>row.name==='guide-44').body
  assert(prefix.length>0 && prefix.length<5000 && service.body().startsWith(prefix))
  guides.splice(43,1)
  assert((await tool.run({action:'read',name:'guide-43'})).error)
})

test('scheduler isolates only authenticated, pure automatic input and its own tool loop',()=>{
  const wake={id:'delivery',source:{kind:'schedule'}}
  const events=[{type:'turn/start'},{type:'user/message',data:wake}]
  const session={snapshotEvents:()=>events}
  const system={role:'system'}, prior={role:'user'}, result={role:'tool'}
  const req=Object.freeze({messages:Object.freeze([system,prior,wake,result])})
  const child=projectRun(req,isolatedMessages(session,req,()=>true))
  assert(isolatedRequest(child) && !isolatedRequest(req))
  assert.equal(child.messages.length,3)
  assert.equal(req.messages.length,4)
  assert.deepEqual(isolatedMessages(session,req,()=>true),[system,wake,result])
  assert.equal(isolatedMessages(session,req,()=>false),undefined)
  events.push({type:'user/message',data:{source:{kind:'user'}}})
  assert.equal(isolatedMessages(session,req,()=>true),undefined)
})

test('durable previews leave raw results intact, page only authorized evidence, never replace twice',()=>{
  const long='x'.repeat(5999)+'🔍'+'hello evidence '.repeat(18000)
  const events=[]
  const add=(type,data,meta={})=>events.push({type,data,seq:events.length,...meta})-1
  add('turn/start',{})
  const call=add('tool/call',{name:'web_search',callId:'c',arguments:'{}'})
  const raw=add('tool/result',{message:{toolCallId:'c',source:{callId:'c'},content:[{type:'text',text:long}]}},
    {surfaceOp:'append',sourceEventSeqs:[call]})
  const prior=add('tool/result',events[raw].data,{surfaceOp:{op:'replace',startSeq:raw,endSeq:raw},sourceEventSeqs:[raw]})
  const recent=add('assistant/message',{message:{content:[{type:'text',text:'x'.repeat(80000)}]}})
  add('turn/end',{})
  const before=add('turn/start',{})
  const session={id:'room',inheritedEventCount:0,header:{createdAt:1},surface:{nodes:[prior,recent]},
    snapshotEvents:()=>events,eventAt:i=>events[i],append(batch){
      for (const [type,data,meta] of batch) {
        const seq=add(type,data,meta)
        if(type==='tool/result')session.surface.nodes[0]=seq
      }
    }}
  const trim=followUpContext({ctx:{get:()=>({estimateMessage:()=>100})}})
  trim.shorten(session)
  const index=session.surface.nodes[0]
  assert(index>before)
  assert.equal(events[raw].data.message.content[0].text,long)
  const {recall}=JSON.parse(events[index].data.message.content[0].text)
  trim.shorten(session)
  assert.equal(session.surface.nodes[0],index)
  const {ref}=recall
  assert.throws(()=>readArchive(session,before,{ref},()=>false))
  assert.equal(readArchive(session,before,{query:'evidence'},()=>true).records.length,1)
  assert.equal(readArchive(session,before,{ref},()=>true).nextOffset,5999)
  assert.throws(()=>readArchive(session,before,{ref,offset:6000},()=>true))
  assert.equal(readArchive(session,before,{ref,offset:5999},()=>true).text,long.slice(5999,11999))
  assert.throws(()=>readArchive({...session,id:'different'},before,{ref},()=>true))
})


test('routine preflight only skips fully observed empty inboxes', async () => {
  const discoverFrom = response => discover(['github'], [], async () => response)
  const none = {text:'[]', truncated:false}
  assert.equal((await discoverFrom(none)).quiet, true)
  for (const change of [{text:'[{"title":"review"}]'},{text:'error'}, {skipped:true}, {truncated:true}, {taskRefs:['a']}])
    assert.equal((await discoverFrom({...none,...change})).quiet, false)
})

test('surface grants narrow live tools independently, retaining explicit role restrictions', () => {
  const r = role({...emptyRole, name:'agent', blocked:['desktopControl','localAgent']})
  const all = ['mcp__codex__codex', 'mcp__playwright__browser_click', 'cua_run_code', 'web_search', 'pwsh']
  assert(restricted(r))
  assert.deepEqual(filterTools(r, all, []), [all[1], 'web_search','pwsh'])
  assert(!permitted({...r, tools:all}, 'cua_run_code'))
  assert(!permitted({...r, tools:['web_search']}, all[1]))
  assert.throws(() => role({...emptyRole, name:'agent',blocked:['unsupported']}))
  assert(inSurface(all[0], surfaceRequest('/cli codex inspect')))
  assert(!inSurface('mcp__opencode__call', surfaceRequest('/cli codex inspect')))
  assert(!inSurface('bash', surfaceRequest('/cli cli-custom inspect')))
  assert(inSurface(all[1], surfaceRequest('/browser open')))
  assert(inSurface('cua', surfaceRequest('/computer inspect')))
  assert.throws(() => surfaceRequest('/cli ./untrusted inspect'))
  assert.throws(() => surfaceRequest('/cli cli-foo__bar inspect'))
  assert.equal(surfaceRequest('document /cli codex only'), undefined)
})


test('one-turn guidance never acquires, persists or confuses a grant', () => {
  const choices = [{name:'one',id:'1'},{name:'two',id:'2'},{name:'two',id:'3'}]
  const original = ['3']
  assert.deepEqual([...turnPins(choices, original, '/use one+two+missing do it')], ['1'])
  assert.deepEqual([...turnPins(choices, original, 'next')], ['3'])
  const directory = {bots:[{id:'1', privateBot:true, route:{model:'m'},targets:[{id:'a',root:'b'}]}], groups:[]}
  assert.deepEqual(roster(directory,'1'),[])
  assert(!canAssign({directory},'bot:1','a','b'))
})


test('published scheduled reports retire inference trace only, never mixed input or unsettled tool pairs', () => {
  const turn = [
    {type:'turn/start',data:{turn:3}},
    {type:'user/message',data:{source:{kind:'schedule'}},surfaceOp:'append'},
    {type:'assistant/message',data:{message:{content:[{type:'text', text:'answer'}]}},surfaceOp:'append'},
    {type:'plugin:ovbot/notification',data:{}},
    {type:'turn/end',data:{turn:3,reason:{kind:'completed'}}},
  ].map((item,seq)=>({...item,seq}))
  const ranges = (known=true) => CoBotSchedules.prototype.retirementRanges.call(
    {heartbeatOnly:()=>true, known:()=>known},turn,[1,2])
  assert.deepEqual(ranges(),[[1,2]])
  assert(!ranges(false))
  turn[1].data.source.kind='user'
  assert(!ranges())
  turn[1].data.source.kind='schedule'
  turn[2].data.message.content=[{type:'tool-call',id:'pending',name:'web_search'}]
  assert(!ranges())
})
