import { crewSessions } from '../packages/collaboration/assistant/core/cobot-crew-sessions.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProjectMemory } from '../packages/collaboration/assistant/core/service.ts'
import { CrewStore } from '../packages/collaboration/assistant/core/cobot-crew-store.ts'
import { sessionWatches } from '../packages/collaboration/assistant/core/session-watch.ts'
import { workspaceSessions } from '../packages/collaboration/assistant/core/workspace-sessions.ts'
import { setDispatchPolicy } from '../packages/collaboration/assistant/core/cobot-dispatch-policy.ts'
import { emptyRole } from '../packages/collaboration/contracts.ts'
import { allowsCall, filterTools, permitted, skillCall, extensionCall } from '../packages/collaboration/tool-access.ts'

const wait = () => new Promise(resolve => setImmediate(resolve))
const primary = {provider:'first', model:'example'}
const second = {provider:'second', model:'example'}
function fixture(t, decide) {
  const path = realpathSync(mkdtempSync(join(tmpdir(),'ov-watch-')))
  const space = {id:'one', path, title:'Example', sessionIds:['local']}
  const events = []
  const session = {id:'local', header:{cwd:path}, inheritedEventCount:0, snapshotEvents: (from=0) => events.slice(from),
    get seq() {return events.length}}
  const messages = [], calls = []
  let route = primary
  const agent = {id:session.id, session, status:'idle', inbox:{nextTurn:[], nextStep:[]},
    model:{current:()=>route, select:m=>{route=m}},followup: msg => messages.push(msg)}
  const summary = {sessionId:session.id, cwd:path, updatedAt:1, running:false, blank:false}
  const registry = {get: id => id === space.id ? space : undefined, archivedSessionIds:[]}
  const services = { workspaceRegistry:registry, agentDefaultModel:{currentSelection:()=>primary},
    sessionController:{list:async()=>({items:[summary]})},
    llm:{listProviders:()=>[{id:second.provider}],listModels:()=>[{id:second.model}],
      isModelInCatalog:()=>true,resolveCallConfig:()=>({})} }
  const ctx = {agents:new Map([[agent.id,agent]]),workingDirectory:{get:()=>path},get:key=>services[key]}
  const memory = new ProjectMemory(ctx, path, async req => {
    calls.push(req)
    return { text:JSON.stringify(await decide?.(req) ?? {action:'wait'}) }
  })
  new CrewStore(memory.state)
  crewSessions(memory)
  const grants = [space]
  const watch = sessionWatches(memory,()=>true, id=>({id}), ()=>grants,
    ()=>({source:{kind:'openvulcan-watch'},content:[{type:'text',text:'continue'}]}))
  t.after(()=>{watch.stop();memory.state.close();rmSync(path,{recursive:true,force:true,maxRetries:4})})
  const config = (action, args={}) => watch.configure({room:'cobot', workspace:space.id, path, action, ...args}).projects[0]
  const emit = (type,data={}) => {
    const e = {type,data,seq:events.length}
    events.push(e)
    watch.event(session,e)
    return e
  }
  const start = (msg={source:{kind:'user'},content:[{type:'text',text:'Work on files'}]})=>{
    emit('turn/start')
    emit('user/message',msg)
  }
  const end = kind=> emit('turn/end',{reason:{kind}})
  const view = ()=>config('watch')
  config('watchProject',{enabled:true})
  return { config, view, start, end, calls, messages, grants, memory, watch, session, agent, registry, emit, space }
}

test('watch is passive by default, scoped and removable across subsequent turns',async t=>{
  const f = fixture(t)
  assert.equal(f.view().auto,false)
  assert.throws(()=>f.config('watchProject',{enabled:true,workspace:'other'}))
  f.start()
  assert.equal(f.view().rows[0].status,'running')
  f.end('completed')
  const feedback = await workspaceSessions(f.memory,{workspaces:()=>f.grants,track(){},watch:()=>[f.view()]},
    {action:'watch'},()=>true,new AbortController().signal)
  assert.equal(feedback.feedback[0].status,'completed')
  assert(!JSON.stringify(feedback).includes('Work on files'))
  f.start();f.end('error')
  assert.equal(f.view().rows[0].status,'error')
  f.config('unwatchSession',{sessionId:'local'})
  f.start();f.end('completed')
  assert.deepEqual(f.view().rows,[])
  assert.equal(f.calls.length,0)
})

test('opted-in error switches provider on the same idle session once, including replay and follow-up events',async t=>{
  const f = fixture(t,()=>({action:'switch',...second}))
  f.config('watchAuto',{enabled:true})
  f.config('watchProject',{room:'other',enabled:true})
  assert.throws(()=>f.config('watchAuto',{room:'other', enabled:true}), /conflict/)
  f.start()
  const event = f.end('error')
  f.watch.event(f.session,event)
  await wait()
  assert.equal(f.calls.length,1,JSON.stringify(f.view()))
  assert.equal(f.calls[0].usageOrigin.purpose,'followup')
  assert.deepEqual(f.agent.model.current(),second)
  assert.equal(f.messages.length,1)
  f.start(f.messages[0]);f.end('error')
  await wait()
  assert.equal(f.messages.length,1)
  assert.equal(f.calls.length,1)
})

test('completed turn may be continued, but a stopped, remote, private or archived turn cannot trigger work',async t=>{
  const f = fixture(t,()=>({action:'follow'}))
  f.config('watchAuto',{enabled:true})
  f.start();f.end('completed')
  await wait()
  assert.equal(f.messages.length,1)
  f.start();f.end('cancelled')
  f.start({source:{kind:'user',principal:'remote'}});f.end('completed')
  f.registry.archivedSessionIds.push('local')
  f.start();f.end('error')
  f.registry.archivedSessionIds.pop()
  f.start({source:{kind:'cobot'}});f.end('completed')
  await wait()
  assert.equal(f.calls.length,1)
})

for (const action of ['revoke','disable','remove','deleted','new-turn','policy','pending']) {
  test('automatic maintenance rechecks before submission after '+action,async t=>{
    let finish
    const f = fixture(t,()=>new Promise(r=>{finish=r}))
    f.config('watchAuto',{enabled:true})
    f.start();f.end('error')
    await wait()
    assert.equal(f.calls.length,1)
    if(action==='revoke') {f.grants.length=0;f.watch.prune();f.grants.push(f.space);assert.equal(f.view().enabled,false)}
    if(action==='disable') f.config('watchAuto',{enabled:false})
    if(action==='remove') f.config('unwatchSession',{sessionId:'local'})
    if(action==='deleted') {
      f.watch.forget(['other'])
      assert.equal(f.view().rows.length,1)
      f.watch.forget(['local'])
      assert.deepEqual(f.view().rows,[])
      assert(f.view().enabled)
    }
    if(action==='new-turn') f.start()
    if(action==='policy') setDispatchPolicy(f.memory.state,'cobot',{mode:'fixed',models:[primary],preference:'balanced'})
    if(action==='pending') f.agent.inbox.nextTurn.push({})
    finish({action:'switch',...second})
    await wait()
    assert.equal(f.messages.length,0)
    assert.deepEqual(f.agent.model.current(),primary)
  })
}

test('dispatcher visibility follows live actions and never bypasses read-only or explicit denial',()=>{
  const allowed = {...emptyRole, tools:['read','gone'], calls:['skill/work/list','image_gen']}
  assert.equal(permitted(allowed,skillCall),true)
  assert.equal(allowsCall(allowed,'skill/work/delete'),false)
  assert.equal(allowsCall(allowed,'image_gen'),true)
  assert.equal(allowsCall({...allowed, review:true},'image_gen'),false)
  assert.equal(permitted({...allowed,calls:[]},extensionCall),false)
  assert.equal(permitted({...allowed,calls:[]},'bash'),false)
  assert.deepEqual(filterTools(allowed,['read','bash',extensionCall,skillCall],[{id:'image_gen'}]),['read',extensionCall])
})
