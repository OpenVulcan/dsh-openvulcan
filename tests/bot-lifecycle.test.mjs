import { test } from 'node:test'
import assert from 'node:assert/strict'
import { assignedAnswer } from '../packages/collaboration/assistant/core/cobot-reports.ts'
import { receipt } from '../packages/collaboration/assistant/core/worker.ts'

const event = (type,data={}) => ({type,data})
const call = event('tool/call',{callId:'a',name:'run_code'})
const ok = event('tool/result',{message:{toolCallId:'a',content:[{type:'text',text:'Script ran'}]}})
const job = event('job/registered',{jobId:'j'})
const settled = (status, extra={}) => event('job/settled',{jobId:'j',status,...extra})
function run(middle, later=[], text='Received') {
  const events=[event('turn/start'),event('user/message',{source:{kind:'cobot'},id:'u1'}),call,...middle,ok,
    event('assistant/message',{message:{content:[{type:'text',text}]}}),
    event('turn/end',{reason:{kind:'completed'}}),...later].map((e,i)=>({...e,seq:i}))
  return assignedAnswer({hidden:()=>false},{messageId:'u1',sessionId:'s1',path:'/fixture'},
    {session:{snapshotEvents:()=>events}}).receipt
}
test('a successful wrapper cannot conceal failed or unsettled PTC children',()=>{
  const data={name:'shell',parentCallId:'a',subCallId:'s',rootCallId:'a'}
  const start=event('tool/ptc-dispatch-start',data)
  const child=event('tool/ptc-dispatch',{...data,isError:true})
  assert.equal(run([start,child,child]).outcome,'partial')
  assert.equal(run([start,child,child]).failed,1)
  assert.equal(run([start]).outcome,'unverified')
  assert.equal(run([event('tool/ptc-dispatch',{...data,isError:false})]).outcome,'complete')
})
test('job settlement follows the exact registration beyond turn end, without borrowing a subsequent job',()=>{
  assert.equal(run([job]).outcome,'unverified')
  assert.equal(run([job],[settled('failed')]).outcome,'failed')
  assert.equal(run([job],[settled('completed',{exitCode:2})]).outcome,'failed')
  assert.equal(run([job],[settled('completed',{detail:'exit code: 7',producerReported:true,cause:'producer',owner:'s1'})]).outcome,'failed')
  assert.equal(run([job],[settled('completed',{detail:'exit code: 0',producerReported:true,cause:'producer',owner:'s1'})]).outcome,'complete')
  assert.equal(run([job],[settled('completed',{owner:'different-session'})]).outcome,'unverified')
  assert.equal(run([job],[settled('failed',{producerReported:false})]).outcome,'failed')
  assert.equal(run([job],[settled('completed',{producerReported:false})]).outcome,'unverified')
  assert.equal(run([job],[settled('completed')]).outcome,'complete')
  assert.equal(run([job],[settled('completed',{jobId:'x'})]).outcome,'unverified')
  assert.equal(run([job],[job,settled('completed')]).outcome,'unverified')
  assert.equal(run([],[job,settled('failed')]).outcome,'complete')
})
test('plain negative delivery reports do not turn into completed artifacts',()=>{
  for (const s of ['视频还没做出来，账号配额已耗尽。','No file was produced.','本次没有产出文件。'])
    assert.notEqual(receipt([],s).outcome,'complete')
  assert.equal(receipt([],'Review finished.').outcome,'complete')
})

import { surfaceLease, surfaceRequest, inSurface } from '../packages/collaboration/tool-access.ts'
import { canHandoff, contextStrategy } from '../packages/collaboration/continuity.ts'
import { selectMcp } from '../packages/collaboration/assistant/core/cobot-agent-runtime.ts'

test('named browser routing and handover are restricted to the selected host turn',()=>{
  const lease=surfaceLease(), a={}, b={}
  const tool='mcp__browser-team__open'
  assert(inSurface(tool,surfaceRequest('/browser @team visit')))
  assert(!inSurface(tool,surfaceRequest('/browser visit')))
  assert(!inSurface(tool,surfaceRequest('/browser @team2 visit')))
  assert.throws(()=>surfaceRequest('/browser @.. visit'))
  assert(!lease.acquire(a,tool))
  assert(!lease.acquire(a,'cua'))
  assert(!lease.acquire(b,'web_search'))
  assert(lease.acquire(b,'cua_run_code'))
  lease.release(b)
  assert(lease.acquire(b,'browser_open'))
  lease.release(a)
  assert(!lease.acquire(b,'cua'))
  assert(lease.acquire(a,tool))
})
test('outstanding work suppresses automatic handoff and cold checkpoints require savings',()=>{
  const events=[event('approval/asked',{id:'a'}),event('approval/decided',{id:'b'}),job]
  assert(!canHandoff(events))
  events.push(settled('completed'))
  assert(!canHandoff(events))
  events.push(event('approval/decided',{id:'a'}))
  assert(canHandoff(events))
  assert(canHandoff([event('job/registered',{jobId:'j',owner:'original'})],'copy'))
  assert(!canHandoff([job,{...settled('completed'),sourceEventSeqs:[1]}]))
  const cold=(text,size,busy)=>contextStrategy(text,'旅行',1,size,10000,1000,busy)
  assert.equal(cold('写代码',9000,true),'continue')
  assert.equal(cold('写代码',9000,false),'handoff')
  assert.equal(cold('继续',9000,false),'checkpoint')
  assert.equal(cold('继续',2000,false),'continue')
})
test('MCP search returns only catalog entries, caps discovery and never matches an unrelated tool',()=>{
  const names=Array.from({length:26},(_,i)=>'mcp__team__search_'+i)
  assert.equal(selectMcp(names,'team SEARCH').length,8)
  assert.deepEqual(selectMcp(names,'private'),[])
  assert.equal(selectMcp(names,names.at(-1))[0],names.at(-1))
})

test('DSH append provenance binds a real shell result to the exact original call without accepting a replay',()=>{
  const shell={...event('tool/call',{name:'pwsh',callId:'p'}),seq:14}
  const result=text=>({...event('tool/result',{message:{toolCallId:'p',source:{kind:'tool',callId:'p'},isError:false,content:[{type:'text',text}]}}),
    seq:15,sourceEventSeqs:[shell.seq],surfaceOp:'append'})
  assert.equal(receipt([shell,result('output')],'ok').outcome,'complete')
  const repeated={...shell,seq:25}
  assert.equal(receipt([shell,result('output'),repeated,result('replay')],'ok').outcome,'unverified')
  assert.equal(receipt([shell,result('output'),repeated,{...result('[exit code: 2]'),sourceEventSeqs:[25]}],'ok').outcome,'partial')
  assert.equal(receipt([shell,{...result('output'),sourceEventSeqs:[3]}],'ok').outcome,'unverified')
  for(const marker of ['[exit code: 4]','[timed out after 1000ms]','[killed by signal: SIGTERM]']){
    assert.equal(receipt([shell,result('output\n'+marker)],'ok').outcome,'failed')
    const ptc=event('tool/ptc-dispatch',{subCallId:'q',rootCallId:'a',name:'bash',isError:false,content:[{type:'text',text:marker}]})
    assert.equal(run([ptc]).outcome,'partial')
  }
  assert.equal(receipt([shell,result('output\n[exit code: 0]')],'ok').outcome,'complete')
})
