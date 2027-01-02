import { dispatchPolicy, setDispatchPolicy } from '../packages/collaboration/assistant/core/cobot-dispatch-policy.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProjectMemory } from '../packages/collaboration/assistant/core/service.ts'
import { Ledger } from '../packages/collaboration/assistant/core/cobot-ledger.ts'
import { cobotCrew } from '../packages/collaboration/assistant/core/cobot-crew.ts'
import { crewProjects } from '../packages/collaboration/assistant/core/cobot-crew-projects.ts'
import { State } from '../packages/collaboration/assistant/core/state.ts'
import { botWorkspaces, CrewStore } from '../packages/collaboration/assistant/core/cobot-crew-store.ts'

function fixture(t, model) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'ov-hand-off-')))
  const ctx = { get: key => key === 'agentDefaultModel' ? {
    currentSelection: () => ({ provider: 'fixture', model: 'member' })
  } : undefined, agents: new Map(), logger: {warn() {}} }
  const memory = new ProjectMemory(ctx, path, model)
  const { state } = memory
  t.after(() => { state.close(); rmSync(path, {recursive:true, force:true}) })
  const ledger = new Ledger(state)
  const store = new CrewStore(state)
  const bot = store.saveBot({name:'Helper',workspaceIds:['direct']}, ['direct'])
  const owner = { id:'main', session:{id:'main', header:{createdAt:1}, seq:8, snapshotEvents:()=>[]} }
  state.set('preferences',{workspaces:['shared', 'missing']})
  ctx.agents.set(owner.id,owner)
  state.set('cobotSession',owner.id)
  const deliveries = []
  const eligible = ['shared','direct','neither'].map(id => ({ id, path:join(path,id), title:id }))
  const api = {
    eligibleWorkspaces: () => eligible,
    workspacesFor: id => eligible.filter(w => (id === 'cobot' ? memory.settings().workspaces : botWorkspaces(state,id)).includes(w.id)),
    permitted: () => true,
    async dispatch(agent, task, args, valid, signal, delivery) {
      assert(valid())
      assert.equal(ledger.taskRoom(task.id), bot.id)
      assert.equal(ledger.taskBot(task.id), bot.id)
      deliveries.push({task, args, delivery})
      return {sessionId:'child',status:'running', mode:'message'}
    }
  }
  const projects = crewProjects(memory, ledger, api, async () => owner, () => true, () => {})
  const crew = cobotCrew(memory,projects,()=>true,async()=>{}, {
    scoped:()=>({accessVersion:()=>1, origins:()=>[], enabled:()=>[]})
  })
  const removed = []
  memory.cobot = {changed: ids => {removed.push(...ids);crew.revoke(ids)}}
  const args = { name:bot.name,workspace:'shared',brief:'Review only the specified module' }
  const assign = (changes={}, valid=()=>true) => crew.assign({...args,...changes},'owner-1',valid,new AbortController().signal)
  const grant = (changes={}, valid=()=>true) => crew.grant({...args,...changes},valid)
  return { state, store, bot, memory, grant, assign, deliveries, crew, removed,
    grants: () => botWorkspaces(state,bot.id) }
}

test('Main can share only live granted workspaces and cannot convert or revoke an owner grant', async t => {
  const f = fixture(t)
  for (const workspace of ['direct','missing','neither']) {
    assert.throws(()=>f.grant({workspace}),/workspace_unavailable/)
    await assert.rejects(f.assign({workspace}),/workspace_unavailable/)
  }
  assert.throws(()=>f.grant({name:'OpenVulcan Bot'}),/member_unavailable/)
  assert.throws(()=>f.grant({},()=>false),/revoked/)
  await assert.rejects(f.assign(),/workspace_unavailable/)
  assert.equal(f.grant().added,true)
  assert.equal(f.grant().added,false)
  assert.deepEqual(f.crew.setup({action:'list'}).bots.find(b=>b.name===f.bot.name).workspaces,['shared'])
  f.store.saveBot({id:f.bot.id,role:'member',delegatedWorkspaceIds:[]})
  assert.deepEqual(f.grants(),['direct','shared'])
  await f.memory.update({workspace:{id:'shared',granted:false}})
  assert.deepEqual(f.removed,[f.bot.id])
  await f.memory.update({workspace:{id:'shared',granted:true}})
  assert.deepEqual(f.grants(),['direct'])
  await f.memory.update({workspace:{id:'direct',granted:true}})
  assert.equal(f.grant({workspace:'direct'}).added,false)
  await f.memory.update({workspace:{id:'direct',granted:false}})
  assert.deepEqual(f.grants(),['direct'])
  assert.equal(f.deliveries.length,0)
})

test('Replacing the main grant list also permanently withdraws inherited access', async t => {
  const f = fixture(t)
  f.grant()
  await f.memory.update({workspaces:['direct']})
  assert.deepEqual(f.removed,[f.bot.id])
  await f.memory.update({workspaces:['shared','direct']})
  assert.deepEqual(f.grants(),['direct'])
  await assert.rejects(f.assign(),/workspace_unavailable/)
})

test('A member can retain an owner grant after the delegated grant is switched off and re-added manually', async t => {
  const f = fixture(t)
  f.grant()
  for (const enabled of [false,true]) f.store.setWorkspaces(f.bot.id,undefined,['shared'],{
    add: enabled?['shared']:[], remove:enabled?[]:['shared']
  })
  await f.memory.update({workspace:{id:'shared',granted:false}})
  assert.deepEqual(f.grants(),['direct','shared'])
  assert.deepEqual(f.removed,[])
})

test('A consultation is visible in the specialist chat and cannot use its private history or owner tools', async t => {
  let ready, done
  const started = new Promise(r=>{ready=r})
  const waiting = new Promise(r=>{done=r})
  const f = fixture(t,async request=>{
    ready(request)
    await waiting
    return {text:'Member advice'}
  })
  f.store.append(f.bot.id,'user','private message')
  const result = f.crew.ask({name:'Helper',question:'Scoped question'},new AbortController().signal,()=>{})
  const req = await Promise.race([started,result])
  assert(!req.input.history)
  assert(!req.input.personalMemory)
  for(const key of ['ovbot_sessions','ovbot_execute','ovbot_conversation_search','ovbot_task','ovbot_schedule'])
    assert(!req.tools[key],key)
  assert.equal(f.store.messages(f.bot.id,1)[0].sender,'cobot')
  done()
  assert.equal((await result).text,'Member advice')
  assert.deepEqual(f.store.messages(f.bot.id,2).map(m=>[m.sender,m.text]),[
    ['cobot','Scoped question'],[f.bot.id,'Member advice']
  ])
  assert.equal(f.store.recent()[0].text,'Member advice')
})

test('Assignment binds the task, request, history search and report destination to the member', async t => {
  const f = fixture(t)
  f.grant()
  const result = await f.assign()
  assert.equal(result.reportsTo,f.bot.name)
  assert.equal(f.deliveries.length,1)
  assert.equal(f.deliveries[0].delivery.room,f.bot.id)
  const request = f.store.taskRequest(f.bot.id,result.taskId)
  assert(request)
  assert.equal(f.store.messages(f.bot.id,10).find(m=>m.id===request.id)?.viaMain,true)
  assert.equal(f.store.search(f.bot.id,'module')[0].viaMain,true)
  assert.equal(f.store.taskRequest('cobot',result.taskId),undefined)
  await assert.rejects(f.assign({brief:'Changed brief'}),/conflict/)
  assert.equal(f.store.messages(f.bot.id,10).length,1)
  assert.equal(f.deliveries.length,1)
})

test('A queued or stale model call cannot issue a task after the parent loses access',async t=>{
  const f = fixture(t)
  f.grant()
  const pending = f.assign()
  await f.memory.update({workspace:{id:'shared',granted:false}})
  await assert.rejects(pending,/revoked|workspace_unavailable|task_unavailable/)
  assert.equal(f.deliveries.length,0)
  assert.deepEqual(f.store.messages(f.bot.id,10),[])
})

test('Group sends deduplicate by id and room, never by content, and roll back failed receipts', async t => {
  const { state, store, bot, crew } = fixture(t)
  const group = store.saveGroup({name:'Review',members:['cobot',bot.id]})
  const data = {action:'send', room:group.id, text:'announcement', announceOnly:true, requestId:crypto.randomUUID()}
  const send = change => crew.call({...data,...change}, new AbortController().signal)
  const receipt = await send()
  assert(receipt.accepted)
  assert.deepEqual(await send(), receipt)
  assert.equal(store.messages(group.id, 10).length, 1)
  await assert.rejects(send({text:'changed'}), /conflict/)
  await send({requestId:crypto.randomUUID()})
  assert.equal(store.messages(group.id, 10).length, 2)
  assert(!store.unread(group.id))
  const fresh = new CrewStore(state)
  const fail = () => {
    fresh.append(bot.id, 'user', 'temporary')
    throw new Error('not committed')
  }
  assert.throws(() => fresh.acceptSend(bot.id, data.requestId, [], fail), /not committed/)
  assert.equal(fresh.messages(bot.id, 10).length, 0)
  const queued = {accepted:true,queued:true,id:15}
  assert.deepEqual(store.acceptSend(bot.id, data.requestId, [], () => queued), queued)
  assert.deepEqual(fresh.acceptSend(bot.id, data.requestId, [], () => assert.fail()), queued)
})

test('Main Bot publications survive profile reopen without replaying legacy or read replies', t => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'ov-main-receipt-')))
  let state = new State(path)
  t.after(() => { state.close(); rmSync(path, {recursive:true, force:true}) })
  function reopen() {
    state.close()
    state = new State(path)
    return new CrewStore(state)
  }
  const legacy = Date.now() + 60000
  state.set('cobotLatest', legacy)
  let store = reopen()
  assert.equal(store.unread('cobot'), undefined)
  const first = store.publishMain()
  assert(first > legacy)
  store = reopen()
  assert.equal(store.unread('cobot'), first)
  const second = store.publishMain()
  assert(second > first)
  store.markRead('cobot', first)
  assert.equal(store.unread('cobot'), second)
  assert.throws(() => store.markRead('cobot', String(second)))
  store.markRead('cobot', second)
  store = reopen()
  assert.equal(store.unread('cobot'), undefined)
  assert.equal(state.get('cobotLatest', 0), second)
  assert(store.publishMain() > second)
})

test('Member and group replies stay unread until their exact latest reply is viewed', async t => {
  const { state, store, bot, crew } = fixture(t)
  const group = store.saveGroup({name:'Review',members:['cobot',bot.id]})
  const read = (room, id) => crew.call({action:'readReply', room, id}, new AbortController().signal)
  const first = store.append(bot.id, bot.id, 'one')
  const second = store.append(bot.id, bot.id, 'two')
  const post = store.append(group.id, bot.id, 'group')
  store.append(group.id, 'user', 'outgoing')
  const fresh = new CrewStore(state)
  assert.equal(fresh.recent().filter(row => row.unread).length, 2)
  await read(bot.id, first.id)
  await read(bot.id, post.id)
  assert.equal(fresh.unread(bot.id), second.id)
  await read(bot.id, second.id)
  assert.equal(fresh.unread(bot.id), undefined)
  assert.equal(fresh.unread(group.id), post.id)
  await read(group.id, post.id)
  assert.equal(fresh.recent().filter(row => row.unread).length, 0)
})

test('Replaying a queued private send reuses the receipt and cannot resurrect a withdrawn message', async t => {
  const started = Promise.withResolvers()
  const gate = Promise.withResolvers()
  const { crew, bot, store } = fixture(t, async () => {
    started.resolve()
    await gate.promise
    return { text:'Advice' }
  })
  const signal = new AbortController().signal
  const busy = crew.ask({ name:bot.name, question:'Check this' }, signal, () => {})
  const send = {action:'send', room:bot.id, text:'follow-up', requestId:crypto.randomUUID()}
  try {
    await Promise.race([started.promise, busy])
    const first = await crew.call(send, signal)
    assert(first.queued)
    assert.deepEqual(await crew.call(send, signal), first)
    await crew.call({action:'withdraw', room:bot.id, id:first.id}, signal)
    assert.deepEqual(await crew.call(send, signal), first)
    const chat = await crew.call({action:'chat', room:bot.id}, signal)
    assert.equal(chat.queued?.length ?? 0, 0)
  } finally {
    gate.resolve()
    await busy
  }
  assert.equal(store.messages(bot.id,10).filter(m => m.text === send.text).length, 0)
})

test('consultation exposes ready public search without private execution and inherits the primary model ceiling', async t => {
  const allowed = { provider: 'allowed', model: 'member' }
  const denied = { provider: 'fixture', model: 'member' }
  const seen = []
  const f = fixture(t, async req => {
    seen.push(req)
    const result = await req.tools.web_search.run({ query: 'public news' })
    assert.equal(result.sources.length, 1)
    assert(!req.tools.ovbot_execute)
    assert(!req.tools.ovbot_sessions)
    return { text: 'ok' }
  })
  const prior = f.memory.ctx.get
  f.memory.ctx.get = key => key === 'web' ? {
    searchReady: provider => provider === allowed.provider,
    search: async () => ({sources:[{title:'Test',url:'https://example.org/', summary:'public'}]})
  } : prior(key)
  const policy = { mode:'auto', models:[allowed], preference:'balanced' }
  setDispatchPolicy(f.state, 'cobot', policy)
  assert.deepEqual(dispatchPolicy(f.state, f.bot.id), policy)
  const ask = name => f.crew.ask({name, question:'Look up public news'}, new AbortController().signal, () => {})
  f.crew.setup({action:'create', bots:[{ name:'Briefing', role:'News', instructions:'Verify sources' }]})
  await ask('Briefing')
  assert.deepEqual(seen[0].route, allowed)
  f.store.saveBot({id:f.bot.id, model:denied})
  await assert.rejects(ask(f.bot.name),/model_unavailable/)
  assert.equal(seen.length,1)
  setDispatchPolicy(f.state, f.bot.id, {...policy,models:[denied]})
  assert.deepEqual(dispatchPolicy(f.state,f.bot.id).models,[])
})

test('a group lead cannot ask a peer on an excluded account when the host web service is absent', {timeout:5000}, async t => {
  const calls = []
  const answer = Promise.withResolvers()
  const f = fixture(t, async req => {
    calls.push(req.route)
    if (req.tools.ovbot_ask_member) {
      try {
        answer.resolve(await req.tools.ovbot_ask_member.run({name:'Peer',question:'Verify the summary'}))
      } catch (error) { answer.reject(error) }
    }
    return {text:'ack'}
  })
  const allowed = {provider:'fixture', model:'member'}
  const peer = f.store.saveBot({name:'Peer',model:{...allowed,provider:'excluded'}})
  const group = f.store.saveGroup({name:'Briefings',members:[f.bot.id,peer.id]})
  setDispatchPolicy(f.state, 'cobot', {mode:'auto',models:[allowed],preference:'balanced'})
  const send = text => f.crew.call({action:'send',room:group.id,text,requestId:crypto.randomUUID()},new AbortController().signal)
  await assert.rejects(send('@Peer Please review'),/model_unavailable/)
  await send('@Helper Please check with the peer')
  const result = await answer.promise
  while (f.crew.isRunning()) await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, [allowed])
  assert.equal(result.error, 'member_unavailable')
})

test('member menus and saves use the same account ceiling as dispatch, including inherited defaults and stale choices', async t => {
  const {crew, bot, memory, store} = fixture(t, () => assert.fail('Configuration must not send a model request'))
  const original = memory.ctx.get
  memory.ctx.get = name => name === 'llm'
    ? {isModelInCatalog: async () => true, resolveCallConfig: async route => route}
    : original(name)
  const allowed = { provider:'authorized', model:'member' }
  const excluded = { provider:'fixture', model:'member' }
  const call = (action, args={}) => crew.call({action,room:bot.id,...args}, new AbortController().signal)
  const policy = models => ({mode:'auto',models,preference:'balanced'})
  await call('saveDispatchPolicy', {policy:policy([allowed, excluded])})
  await call('saveDispatchPolicy', {room:'cobot',policy:policy([allowed])})
  const view = await call('dispatchPolicy')
  assert.deepEqual(view.ceiling,[allowed])
  assert.deepEqual(view.policy.models,[allowed])
  const menu = await call('chat')
  assert.deepEqual(menu.modelCeiling,view.ceiling)
  assert.deepEqual(menu.defaultModel,allowed)
  await assert.rejects(call('saveDispatchPolicy',{policy:policy([excluded])}),/model_unavailable/)
  await assert.rejects(call('saveBot',{bot:{id:bot.id,model:excluded}}),/model_unavailable/)
  store.saveBot({id:bot.id,model:excluded})
  const worker = () => crew.workflowDirectory().bots.find(b=>b.id===bot.id)
  assert.equal(worker().route, undefined)
  assert.deepEqual(store.bots().find(b=>b.id===bot.id).model,excluded)
  await call('saveDispatchPolicy',{room:'cobot',policy:null})
  assert.deepEqual(worker().route, excluded)
  assert.deepEqual((await call('dispatchPolicy')).policy.models,[allowed,excluded])
})

test('consultations respect per-member web choices without hiding public search from other Bots', async t => {
  const seen = []
  const {crew, bot, memory, store} = fixture(t, async req => {
    seen.push([!!req.tools.web_search, !!req.tools.web_fetch])
    return {text:'ok'}
  })
  const second = store.saveBot({name:'Reporter'})
  const original = memory.ctx.get
  memory.ctx.get = key => key === 'web' ? {search() {}, fetch() {}} :
    key === 'openvulcanBotAccess' ? {tool:(id,name) => id !== bot.id || name !== 'web_search'} : original(key)
  for (const {name} of [bot,second]) await crew.ask({name,question:'Find public news'},new AbortController().signal,()=>{})
  assert.deepEqual(seen, [[false,true],[true,true]])
})

test('profile changes only preview text and stale model responses are rejected',async t=>{
  let beforeResponse=()=>{}
  const f=fixture(t,async req=>{
    assert.equal(req.tools,undefined)
    assert.equal(req.input.name,'Helper')
    beforeResponse()
    return {text:JSON.stringify({role:'Editor'})}
  })
  const suggest=()=>f.crew.call({action:'suggestProfile',room:f.bot.id,text:'edit'},new AbortController().signal)
  const result=await suggest()
  assert.deepEqual(result.changes,{role:'Editor'})
  assert.equal(f.store.bots().find(b=>b.id===f.bot.id).role,'')
  beforeResponse=()=>f.store.saveBot({id:f.bot.id,role:'Other'})
  await assert.rejects(suggest(),/revoked/)
})

test('the owner gateway only sends standalone questions and rejects private profiles',async t=>{
  const received=[]
  const f=fixture(t,async req=>{received.push(req);return {text:'reply'}})
  const toggle=(mode)=>f.crew.call({action:'gateway',mode,channel:'api',room:f.bot.id},new AbortController().signal)
  const route=await toggle('start')
  try {
    const res=await fetch(route.url+'/v1/ask',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+route.token},
      body:JSON.stringify({text:'question'})})
    assert.equal(res.status,200)
    assert.equal(received.length,1)
    assert.deepEqual(Object.keys(received[0].input).sort(),['question','role'])
    assert.equal(received[0].tools,undefined)
    assert.equal(received[0].usageOrigin.bot,f.bot.id)
  } finally { await toggle('stop') }
  f.store.saveBot({id:f.bot.id,privateBot:true})
  await assert.rejects(toggle('start'))
})

test('group stages execute in order, require an independent verdict, and stop for rework',async t=>{
  const calls=[]
  const f=fixture(t, async req=>{
    calls.push(req.input)
    assert.deepEqual(Object.keys(req.tools ?? {}),[])
    if (req.input.requirement) return {text: JSON.stringify({accept:req.input.requirement==='first',reason:'evidence'})}
    return {text:'answer'}
  })
  const peer=f.store.saveBot({name:'Reviewer'})
  const group=f.store.saveGroup({name:'Group',members:[f.bot.id,peer.id]})
  const call=opts=>f.crew.call({room:group.id,...opts},new AbortController().signal)
  const plan={action:'stage',decision:'plan',revision:0,note:'first\nsecond\nthird',owners:Array(3).fill(f.bot.id)}
  await assert.rejects(call({...plan,reviewer:f.bot.id}),/invalid_input/)
  await call({...plan,reviewer:peer.id})
  await call({action:'advanceStages',automatic:true,revision:1})
  const saved=f.state.get('crewStages:'+group.id)
  assert.equal(saved.active,1)
  assert.deepEqual(saved.reviews.map(r=>r.action),['accept','rework'])
  assert(saved.reviews.every(r=>r.reviewer === peer.id))
  assert.equal(calls.length,4)
  assert.equal(f.store.messages(group.id,10).length,4)
  await assert.rejects(call({action:'advanceStages',revision:1}),/conflict/)
})

test('side context is opt-in, scoped and reset by a changed transcript',async t=>{
  const calls=[]
  const f=fixture(t,async req=>{calls.push(req); return {text:'OK'}})
  const room=f.bot.id
  f.store.append(room,'user','visible')
  f.store.append(room,room,'restricted',undefined,['hidden-path'])
  const ask=(contextual,thread)=>f.crew.call({room,action:'side',text:'why',contextual,thread},new AbortController().signal)
  await ask(false)
  assert.equal(calls.at(-1).input.context,undefined)
  const first=await ask(true)
  assert.deepEqual(calls.at(-1).input.context,[['user','visible']])
  assert.equal(calls.at(-1).tools,undefined)
  const second=await ask(true,first.thread)
  assert.equal(calls.at(-1).input.pairs.length,1)
  f.store.append(room,'user','new')
  await ask(true,second.thread)
  assert.deepEqual(calls.at(-1).input.pairs,[])
  assert.equal(f.store.messages(room,10).length,3)
})

test('a model plan remains an editable draft, with no execution and no foreign owner',async t=>{
  let owner
  const f=fixture(t,async req=>{
    assert.equal(req.tools,undefined)
    assert.equal(req.input.objective,'objective')
    return {text:JSON.stringify([{requirement:'write',owner}])}
  })
  const peer=f.store.saveBot({name:'Reviewer'})
  const group=f.store.saveGroup({name:'Group',members:[f.bot.id,peer.id]})
  const draft=()=>f.crew.call({room:group.id,action:'draftStages',planner:f.bot.id,note:'objective'},new AbortController().signal)
  owner='not-a-member'
  await assert.rejects(draft(),/invalid_input/)
  owner=peer.id
  assert.deepEqual(await draft(),{note:'write',owners:[owner]})
  assert(!f.state.get('crewStages:'+group.id))
  assert.equal(f.store.messages(group.id,10).length,0)
})

test('pausing an automatic review discards even a late acceptance without launching another stage',async t=>{
  const pending=Promise.withResolvers(), release=Promise.withResolvers()
  const f=fixture(t,async req=>{
    if(!req.input.requirement) return {text:'delivered'}
    pending.resolve()
    await release.promise
    return {text:JSON.stringify({accept:true,reason:'late'})}
  })
  const peer=f.store.saveBot({name:'Reviewer'})
  const group=f.store.saveGroup({name:'Group',members:[f.bot.id,peer.id]})
  const call=opts=>f.crew.call({room:group.id,...opts},new AbortController().signal)
  await call({action:'stage',decision:'plan',revision:0,note:'first\nsecond',owners:[f.bot.id,f.bot.id],reviewer:peer.id})
  const running=call({action:'advanceStages',revision:1,automatic:true})
  await Promise.race([pending.promise,running])
  await assert.rejects(call({action:'advanceStages',revision:1,automatic:true}),/conflict/)
  await call({action:'pauseStages'})
  release.resolve()
  await assert.rejects(running)
  assert.equal(f.state.get('crewStages:'+group.id).active,0)
  assert.equal(f.store.messages(group.id,10).length,2)
})
