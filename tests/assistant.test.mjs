import { assistantGuides } from '../packages/openvulcan/src/assistant-guides.js'
import { notifications } from '../packages/notifications/client.ts'
import { uiDispatcher } from '../packages/collaboration/assistant/core/ui.ts'
import { crewSessions } from '../packages/collaboration/assistant/core/cobot-crew-sessions.ts'
import { attention, isWatching } from '../packages/collaboration/assistant/attention.js'
import { assignmentBrief, assignmentPrompt, delegatedObjective, mainPrompt, memberPrompt, workspaceGuide } from '../packages/collaboration/assistant/core/bot-prompts.ts'
import { crewSkills, readCrewSkill } from '../packages/collaboration/assistant/core/cobot-crew-tools.ts'
import zh from '../packages/collaboration/assistant/locale/zh.json' with { type: 'json' }
import en from '../packages/collaboration/assistant/locale/en.json' with { type: 'json' }
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CrewStore, botAllows } from '../packages/collaboration/assistant/core/cobot-crew-store.ts'
import { workspaceSessions } from '../packages/collaboration/assistant/core/workspace-sessions.ts'
import { ProjectMemory } from '../packages/collaboration/assistant/core/service.ts'

async function withProfile(run) {
  const profile = mkdtempSync(join(tmpdir(), 'ov-assistant-'))
  const selection = { provider: 'default-provider', model: 'example', reasoningEffort: 'high' }
  const workspaces = [{ id: 'first' }, { id: 'second' }]
  const ctx = {
    get(key) {
      if (key === 'agentDefaultModel') return { currentSelection: () => selection }
      if (key === 'workspaceRegistry') return { list: () => workspaces }
    },
  }
  const memory = new ProjectMemory(ctx, profile, () => assert.fail('unexpected inference'))
  try {
    await run(memory, selection, workspaces)
  } finally {
    await memory.close()
    rmSync(profile, { recursive: true, force: true })
  }
}

test('the built-in Bot follows the current DSH model until an explicit selection', () =>
  withProfile(async (memory, selection) => {
    assert.equal(memory.settings().cobotEnabled, true)
    assert.equal(memory.settings().enabled, false)
    assert.deepEqual(memory.route('cobot'), selection)
    selection.model = 'new-default'
    assert.equal(memory.route('cobot').model, selection.model)
    const explicit = { provider: 'alternate', model: 'other' }
    await memory.update({ cobot: explicit })
    assert.deepEqual(memory.route('cobot'), explicit)
  }))

test('workspace access is opt-in even with existing preferences and newly added projects', () =>
  withProfile(async (memory, _, workspaces) => {
    assert.deepEqual(memory.settings().workspaces, [])
    memory.state.set('preferences', { dailyBudget: 2 })
    assert.deepEqual(memory.settings().workspaces, [])
    await memory.update({ workspace: { id: 'second', granted: true } })
    workspaces.push({ id: 'another' })
    assert.deepEqual(memory.settings().workspaces, ['second'])
    await memory.update({ workspace: { id: 'second', granted: false } })
    assert.deepEqual(memory.settings().workspaces, [])
    assert.equal(memory.settings().dailyBudget, 2)
  }))

test('creating, editing, and reopening a Bot never inherit the main assistant grants', () =>
  withProfile(async (memory, _, workspaces) => {
    const ids = workspaces.map(w => w.id)
    await memory.update({ workspace: { id: 'first', granted: true } })
    const store = new CrewStore(memory.state)
    const helper = store.saveBot({ name: 'Helper' }, ids)
    assert(!botAllows(helper, 'first'))
    store.setWorkspaces(helper.id, ['second'], ids)
    store.saveBot({ id: helper.id, name: 'Review' }, ids)
    const reopened = new CrewStore(memory.state)
    const bot = reopened.bots().find(item => item.id === helper.id)
    assert(!botAllows(bot, 'first'))
    assert(botAllows(bot, 'second'))
    assert.deepEqual(reopened.skillIds(helper.id), [])
    assert.deepEqual(memory.settings().workspaces, ['first'])
  }))

test('workspace history uses current grants, ignores private sessions and reads only local dialogue', async () => {
  const workspace = {id:'w', path:'/project', sessionIds:['ok','child','archived','moved','private','forgotten']}
  const items = workspace.sessionIds.map(sessionId => ({sessionId, cwd:sessionId==='moved'?'/other':workspace.path,
    parentSessionId:sessionId==='child'?'ok':undefined, updatedAt:100, blank:false, running:false}))
  const registry = {get:id=>id==='w'?workspace:undefined, archivedSessionIds:['archived']}
  const controller = {list:async()=>({items})}
  let granted = true
  const read = (kind,text,principal) => ({type:'user/message', data:{source:{kind,principal},content:[{type:'text',text}]}})
  const reply = text => ({type:'assistant/message',data:{message:{content:[{type:'text',text}]}}})
  const events = [
    {type:'turn/start'},read('user','prompt'), read('runtime-context','hidden'),reply('answer'),{type:'turn/end'},
    {type:'turn/start'},read('user','remote','connector'),reply('private'),{type:'turn/end'},
    {type:'turn/start'},read('schedule','timer'),reply('private'),{type:'turn/end'},
  ]
  const memory = {
    ctx:{get:key=>({workspaceRegistry:registry,sessionController:controller})[key], agents:new Map()},
    state:{db:{prepare:()=>({all:()=>[{id:'private'}]})}},projects:{boundId:()=>undefined},files:{pending:()=>false},
    ranges:()=>[{sessionId:'forgotten'}],permits:()=>true,
    history:{checkReadSize:async()=>{},session:async()=>({id:'ok',header:{cwd:workspace.path},snapshotEvents:()=>events})},
  }
  const tracked = []
  const access = {workspaces:()=>granted?[workspace]:[],track:path=>tracked.push(path)}
  const run = args=>workspaceSessions(memory,access,args,()=>true,new AbortController().signal)
  assert.deepEqual((await run({action:'list'})).sessions.map(r=>r.sessionId),['ok'])
  const get = sessionId=>run({action:'read', sessionId})
  assert.deepEqual((await get('ok')).messages.map(m=>m.text),['prompt','answer'])
  for (const id of ['archived','moved','private','forgotten','child','unknown']) await assert.rejects(get(id),/session_unavailable/)
  memory.history.checkReadSize = async()=>{ granted=false }
  await assert.rejects(get('ok'),/revoked/)
  assert.deepEqual(tracked,[workspace.path,workspace.path])
  assert.deepEqual((await run({action:'list'})).sessions,[])
  granted=true
  memory.history.checkReadSize = async()=>{}
  await assert.rejects(run({action:'list',workspace:'other'}),/workspace_unavailable/)
  await assert.rejects(run({action:'list',offset:-1}),/invalid_input/)
  for (let i=1;i<=26;i++) {
    const sessionId='other-'+i
    workspace.sessionIds.push(sessionId)
    items.push({sessionId,cwd:workspace.path,projections:{values:{title:{title:'token=private-value'}}}})
  }
  const page=await run({action:'list'})
  assert.equal(page.total,27)
  assert.equal(JSON.stringify(page).includes('private-value'),false)
  const rest=await run({action:'list',offset:page.nextOffset})
  assert.equal(new Set([...page.sessions,...rest.sessions].map(r=>r.sessionId)).size,27)
  assert.equal(rest.nextOffset,undefined)
  for (let i=1;i<=6;i++) events.push({type:'turn/start'},read('user','q'+i),reply('a'+i),{type:'turn/end'})
  const latest=await get('ok')
  assert.equal(latest.messages.at(-1).text,'a6')
  const older=await run({action:'read',sessionId:'ok',offset:latest.nextOffset})
  assert.deepEqual(older.messages.concat(latest.messages).map(m=>m.text),
    ['prompt','answer',...Array.from({length:6},(_,i)=>['q'+(i+1),'a'+(i+1)]).flat()])
  const loadSession=memory.history.session
  memory.history.session=async()=>{granted=false;return loadSession()}
  await assert.rejects(get('ok'),/revoked/)
})

test('ordinary sessions can be found by title and read past a split emoji without exposing private history', () =>
  withProfile(async memory => {
    const root = { id: 'w', path: '/project', sessionIds: ['a', 'internal'] }
    crewSessions(memory).created('team',root,{ id:'owned',header:{createdAt:1},seq:1 })
    root.sessionIds.push('owned')
    const items = root.sessionIds.map(sessionId => ({ sessionId, cwd: root.path,
      projections: { values: { title: { title: sessionId === 'a' ? 'Review report' : 'Assignment' } } } }))
    memory.ctx.agents = new Map()
    memory.ctx.get = key => ({
      workspaceRegistry: { get: () => root, archivedSessionIds: [] },
      sessionController: { list: async () => ({ items }) },
    })[key]
    const text = '中'.repeat(1199) + '😀' + '长'.repeat(1300)
    const session = id => ({ id, header: { cwd: root.path }, snapshotEvents: () => [
      { type: 'turn/start' },
      { type: 'user/message', seq: 7, data: { source: { kind: id === 'a' ? 'user' : 'cobot-crew-agent' },
        content: [{ type:'text', text }] } }, { type: 'turn/end' },
    ] })
    memory.history.session = session
    memory.history.checkReadSize = async () => {}
    let allowed = true
    const run = args => workspaceSessions(memory, { workspaces: () => [root], track(){} }, args,
      () => allowed, new AbortController().signal)
    const found = await run({ action: 'list', query: 'REVIEW' })
    assert.deepEqual(found.sessions.map(s=>s.sessionId), ['a'])
    assert.equal(found.sessions[0].content, 'unchecked')
    const read = { action: 'read', sessionId: 'a' }
    let page = (await run(read)).messages[0]
    assert.equal(page.continuation.message,'7')
    await assert.rejects(run({ ...page.continuation, offset: 1200 }), /invalid_input/)
    await assert.rejects(run({ ...page.continuation, message: '9' }), /message_unavailable/)
    let value = page.text
    while (page.continuation) {
      page = (await run(page.continuation)).messages[0]
      assert(!/[\ud800-\udfff]/u.test(page.text))
      value += page.text
    }
    assert.equal(value, text)
    await assert.rejects(run({ ...read, sessionId:'internal' }), /session_unavailable/)
    assert.deepEqual((await run({ action:'list' })).sessions.map(s=>s.sessionId), ['a'])
    allowed = false
    await assert.rejects(run({ ...read, message:'7', offset: 1199 }), /owner_request_required/)
  }))

test('nickname is independent of the stable main identity and concurrent edits cannot overwrite it', () =>
  withProfile(memory => {
    const store = new CrewStore(memory.state)
    store.saveBot({ name: 'Helper' })
    store.renameMain('小研', '')
    assert.equal(new CrewStore(memory.state).bots().find(bot => bot.id === 'cobot').name, '小研')
    assert.throws(()=>store.renameMain('Other', ''), /conflict/)
    assert.throws(()=>store.renameMain('Ｈelper', '小研'), /conflict/)
    assert.throws(()=>store.renameMain('@someone', '小研'), /invalid_input/)
    assert.throws(()=>store.saveBot({name:'小研'}), /conflict/)
    assert.throws(()=>store.saveBot({name:'OpenVulcan Bot'}), /conflict/)
    store.renameMain('', '小研')
    assert.equal(store.nickname(), undefined)
  }))

test('the management library and permission picker project the same live host guides without enabled memory', () =>
  withProfile(async memory => {
    const row = { id: 'vulcan:example', name: 'Example', description: 'Ready', version: '/private/guide' }
    const live = { list: () => [row] }
    const ctx = memory.ctx, get = ctx.get.bind(ctx)
    let enabled = true
    ctx.get = key => enabled && key === 'openvulcanAssistantSkills' ? live : get(key)
    const dispatch = uiDispatcher(ctx, memory, {})
    memory.memoryInstalled = false
    const list = () => dispatch('skills', { op: 'host' }, new AbortController().signal)
    const [{ id, name, description }] = crewSkills(memory, [])
    assert.deepEqual(await list(), { enabled: true, items: [{ id, name, description }] })
    enabled = false
    assert.deepEqual(await list(), { enabled: false, items: [] })
    assert.deepEqual(crewSkills(memory, []), [])
  }))

test('guide selection works without saved memory, rechecks live identity, and exposes no filesystem path', () => {
  let rows = [{id:'vulcan:official.work',name:'vulcan-work',description:'Office',version:'one'}]
  const memory = { active: () => false, ctx: {get: key => key === 'openvulcanAssistantSkills' && { list: () => rows }} }
  const [row] = crewSkills(memory, [])
  assert.equal(row.name, 'vulcan-work')
  assert.deepEqual(crewSkills(memory, [], []), [])
  assert(readCrewSkill(memory, row).body.includes(row.name))
  assert.throws(()=>readCrewSkill(memory, row, {path:'SKILL.md'}))
  rows = [{...rows[0],version:'two'}]
  assert.throws(()=>readCrewSkill(memory,row), /unavailable/)
  rows = []
  assert.deepEqual(crewSkills(memory, [], [row.id]), [])
  assert.throws(()=>readCrewSkill(memory,row))
})

test('dispatch receipts recover only the brief for both generations and every checkout and delivery mode', () => {
  const brief = 'Check the build.\nPreserve local changes.'
  for (const tree of [undefined, { branch: 'check/feature' }]) {
    for (const team of [false, true]) for (const direct of [false, true]) {
      const prompt = assignmentPrompt(brief, tree, team, direct)
      const previous = prompt.replace('Delegated by OpenVulcan Bot.', 'Delegated by CoBot.')
        .replace('the coordinating assistant can ask', 'CoBot can ask')
      for (const delivery of [previous, prompt]) {
        assert.equal(assignmentBrief(delivery, tree), brief)
        if (!direct) assert.ok(delegatedObjective(delivery))
      }
    }
  }
  assert.equal(delegatedObjective(brief), false)
  assert.equal(assignmentBrief(brief), brief)
})

test('owner, member and workspace prompts reflect their visible tools', () => {
  const background = mainPrompt({ sessions:false, connected:false, skills:false, memory:false })
  assert(!background.includes('ovbot_sessions'))
  assert(!background.includes('ovbot_conversation_search'))
  assert(!background.includes('ovmemory_skill'))
  assert(mainPrompt({sessions:true, skills:true, memory:true}).includes('ovbot_sessions'))
  assert(!memberPrompt({tools:{}}).includes('ovbot_sessions'))
  assert(memberPrompt({tools:{ovbot_sessions:{}}}).includes('ovbot_sessions'))
  assert.equal(workspaceGuide([],false), '')
  assert(workspaceGuide(['vulcan-work'], true).includes('vulcan_tools_call'))
})

test('hidden or unfocused chat keeps unread status, only fresh publications can notify', () => {
  const doc = {visibilityState:'visible',hasFocus:()=>false}
  assert(!isWatching(true,doc))
  doc.hasFocus = () => true
  assert(isWatching(true,doc))
  assert(!isWatching(false,doc))
  doc.visibilityState = 'hidden'
  assert(!isWatching(true,doc))
  const push = attention(), calls=[]
  const tick = (at, visible=false) => push({ enabled:true, latest:at, notification:{ at,kind:'complete' } }, visible, k=>calls.push(k))
  tick(5)
  tick(6,true)
  tick(6)
  tick(7)
  tick(7)
  tick(5)
  const reply = { enabled:true, latest:8, reply:{ at:8,kind:'reply' } }
  push(reply, false, k=>calls.push(k))
  push(reply, false, k=>calls.push(k))
  assert.deepEqual(calls,['complete','reply'])
})

test('activity finds localized actions using the same installed catalogs as the UI', () =>
  withProfile(memory => {
    memory.state.set('preferences', {enabled:true, workspaces:[]})
    memory.activity.setEnabled(true)
    memory.activity.record(()=>({ kind:'clean',scope:'global',started:Date.now() }))
    for (const catalog of [zh,en]) {
      const query = catalog['journal.kind.clean']
      assert(query)
      assert.equal(memory.activity.view({query,source:'memory'}).total,1)
      assert.equal(memory.activity.view({query,source:'cobot'}).total,0)
    }
  }))

test('VulcanSkills exposes registered explicit packages and AI guides but never manual-only or disabled packages', () => {
  const tool = { name: 'kit_read', effective:'explicit' }
  const common = { enabled:true, tools:[], description:'Use for tests' }
  const rows = [
    { ...common, id:'kit', tools:[tool] }, { ...common, id:'work', guide:'work' },
    { ...common, id:'manual', guide:'manual' }, { ...common, id:'off', enabled:false, tools:[tool] },
    { ...common, id:'bad', error:'failed', tools:[tool] },
  ]
  const guides = new Map(['work','manual'].map(name => [name, {
    content:'secret path',candidate:{ name,locator:'hash',invocation:{ modelInvocable:name==='work' } },
  }]))
  const tools = new Map([[tool.name,{digest:'revision'}]])
  const visible = assistantGuides(rows,guides,tools)
  assert.deepEqual(visible.map(row=>row.id), ['vulcan:kit','vulcan:work'])
  assert.equal(visible.find(row=>row.name==='kit').direct,true)
  assert(!JSON.stringify(visible).includes('secret path'))
  assert.deepEqual(assistantGuides(rows,guides,new Map()).map(row=>row.id),['vulcan:work'])
})

test('Bot notices honor device opt-in, subcategories, permission, routing and disposal', t => {
  const calls = []
  const window = Object.assign(new EventTarget(), {focus:()=>calls.push('focus')})
  class Notice {
    static permission = 'granted'
    constructor(title, { body }) { this.body=body; calls.push(this) }
    close() {}
  }
  for (const [key,value] of Object.entries({ window, Notification:Notice, localStorage:{ getItem:()=>null, setItem(){} } })) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{value,configurable:true})
    t.after(()=>{ if(old) Object.defineProperty(globalThis,key,old); else delete globalThis[key] })
  }
  const store = notifications({remote:{$on:()=>()=>{}}}, id=>id)
  const send = (kind='complete') => store.assistant(kind,'generic',()=>calls.push('bot'))
  send()
  store.toggle('enabled')
  store.toggle('completed')
  send()
  Notice.permission = 'denied'
  send('failed')
  assert.deepEqual(calls,[])
  Notice.permission = 'granted'
  send('failed')
  assert.equal(calls[0].body,'generic')
  calls[0].onclick()
  assert.deepEqual(calls.slice(1),['focus','bot'])
  store.toggle('error')
  send('attention')
  send('replyFailed')
  store.dispose()
  send('failed')
  assert.equal(calls.length,3)
})

test('profile and global Markdown are revisioned, permission checked and retained across component toggles', () =>
  withProfile(async memory => {
    const ctx = memory.ctx
    const get = ctx.get.bind(ctx)
    let locked = false
    ctx.get = name => name === 'sandboxPolicy' ? {resolve:()=>({mode:locked?'read-only':'workspace-write'})} : get(name)
    const dispatch = uiDispatcher(ctx,memory)
    const call = (input={}) => dispatch('markdown',{scope:'global',page:'profile',op:'read',...input},new AbortController().signal)
    const empty = await call()
    const save = (text,revision=empty.revision) => call({op:'save',text,revision})
    assert(!empty.exists)
    assert.equal((await call({page:'notes'})).exists,false)
    await assert.rejects(save('汉'.repeat(30000)),/invalid_input/)
    await assert.rejects(save('a\0b'),/invalid_input/)
    const created = await save('# Profile\nPrefer short explanations.')
    assert.equal((await call()).text,created.text)
    assert.notEqual((await call({page:'notes'})).revision,created.revision)
    await assert.rejects(save('stale'),/conflict/)
    locked = true
    await assert.rejects(save('overwritten',created.revision),/read_only/)
    locked = false
    assert.equal(memory.personalContext(),undefined)
    memory.state.set('preferences',{enabled:true,cobotEnabled:true})
    memory.botsInstalled = false
    assert.equal(memory.settings().cobotEnabled,false)
    const preview = memory.personalContext()
    assert.equal(preview.input.profile,created.text)
    assert(preview.valid())
    memory.memoryInstalled = false
    memory.botsInstalled = true
    assert(!preview.valid())
    assert.equal(memory.settings().enabled,false)
    assert.equal(memory.settings().cobotEnabled,true)
    await assert.rejects(call(),/unavailable/)
    assert.equal(memory.personalContext(),undefined)
    memory.memoryInstalled = true
    assert.equal(memory.settings().enabled,true)
    assert.deepEqual(await call(),created)
    assert.equal((await save('',created.revision)).exists,false)
    assert(!preview.valid())
  }))

test('stopping memory cancels its own requests without stopping the Bots runtime', async () => {
  const profile = mkdtempSync(join(tmpdir(),'ov-assistant-'))
  const memory = new ProjectMemory({get:()=>undefined},profile,async request=>request.signal)
  try {
    const signal = memory.stop.signal
    const run = kind => memory.model({kind,signal})
    const chat = await run('chat'), extraction = await run('extract')
    memory.memoryInstalled = false
    assert(extraction.aborted)
    assert(!chat.aborted)
    memory.memoryInstalled = true
    assert(!(await run('organize')).aborted)
    assert(extraction.aborted)
  } finally {
    await memory.close()
    rmSync(profile,{recursive:true,force:true})
  }
})

test('project Markdown reads do not bind, edits require current workspace and only reach that project', () =>
  withProfile(async (memory, _, workspaces) => {
    const ctx = memory.ctx
    const first = mkdtempSync(join(memory.state.directory,'workspace-a-'))
    const second = mkdtempSync(join(memory.state.directory,'workspace-b-'))
    workspaces[0].path = first
    workspaces[1].path = second
    const lookup = ctx.get.bind(ctx)
    ctx.get = key => key === 'workspaceRegistry'
      ? { list:()=>workspaces, get:id=>workspaces.find(w=>w.id===id) } : lookup(key)
    const dispatch = uiDispatcher(ctx,memory)
    const call = (space, args={}) => dispatch('markdown',{op:'read',page:'notes',
      workspaceId:space.id,path:space.path,...args},new AbortController().signal)
    const { revision } = await call(workspaces[0])
    assert.equal(memory.projects.inspect(first).id,null)
    const change = {op:'save',text:'Project A convention',revision}
    await assert.rejects(call(workspaces[0],{...change,path:second}),/project_unavailable/)
    await assert.rejects(call(workspaces[1],change),/conflict/)
    await assert.rejects(call(workspaces[0],{...change,page:'profile'}),/invalid_input/)
    const stored = await call(workspaces[0],change)
    assert.deepEqual(await call(workspaces[0]),stored)
    assert(!(await call(workspaces[1])).exists)
    memory.botsInstalled = false
    memory.state.set('preferences',{enabled:true})
    const agent = {id:'ordinary',session:{id:'ordinary',header:{cwd:first},snapshotEvents:()=>[]}}
    ctx.agents = {get:id=>id===agent.id && agent}
    ctx.workingDirectory = {get:session=>session.header.cwd}
    assert(memory.context(agent).includes(change.text))
    agent.session.header.agentPreset = 'openvulcan-assistant'
    assert(!memory.context(agent))
    agent.session.header = {cwd:second}
    assert(!memory.context(agent)?.includes(change.text))
  }))
