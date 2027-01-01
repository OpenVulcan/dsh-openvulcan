import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ProjectMemory } from '../packages/collaboration/assistant/core/service.ts'
import { Ledger } from '../packages/collaboration/assistant/core/cobot-ledger.ts'
import { cobotCrew } from '../packages/collaboration/assistant/core/cobot-crew.ts'
import { crewProjects } from '../packages/collaboration/assistant/core/cobot-crew-projects.ts'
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
