import { receiptLabel } from '../packages/collaboration/assistant/window-state.js'
import { crewAgentRuntime } from '../packages/collaboration/assistant/core/cobot-agent-runtime.ts'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { State } from '../packages/collaboration/assistant/core/state.ts'
import { CrewStore } from '../packages/collaboration/assistant/core/cobot-crew-store.ts'
import { callGroups } from '../packages/collaboration/tool-access.ts'
import { chapter } from '../packages/collaboration/continuity.ts'
import { receipt, projectStatus, idleWatch } from '../packages/collaboration/assistant/core/worker.ts'
import { turnPins } from '../packages/collaboration/assistant/core/bundled-skills.ts'
import { planOf, reviewStage, vault, profilePreview, stageBrief } from '../packages/collaboration/assistant/core/bot-work.ts'
import { gateways } from '../packages/collaboration/assistant/core/bot-gateway.ts'
import { relayMessage } from '../packages/collaboration/assistant/core/bot-relay.ts'

function fixture(t) {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'ov-delivery-')))
  let state = new State(path)
  t.after(() => { state.close(); rmSync(path, { recursive:true, force:true }) })
  return { state, store: new CrewStore(state), reopen() { state.close(); state = new State(path); return new CrewStore(state) } }
}
const result = (id, value) => ({ type:'tool/result', data:{ message:{ toolCallId:id, content:[{ type:'text', text:JSON.stringify(value) }] } } })
const call = id => ({ type:'tool/call', data:{callId:id} })

test('worker outcome distinguishes a successful host turn from actual delivery', () => {
  const failure = {success:false, error:'no credentials'}
  assert.equal(receipt([], '视频暂未生成成功。').outcome, 'blocked')
  assert.equal(receipt([call('a')], 'Done').outcome, 'unverified')
  assert.equal(receipt([result('a',failure)], 'Done').outcome, 'failed')
  assert.equal(receipt([result('a',{task_id:'job',model:'m'})], 'Queued').outcome, 'unverified')
  const files = result('b',{ output:'private-file',bytes:1024 })
  const partial = receipt([result('a',failure),files,files], 'Done')
  assert.equal(partial.outcome, 'partial')
  assert.equal(partial.files, 1)
  assert(!JSON.stringify(partial).includes('private-file'))
  assert.equal(projectStatus('complete',partial),'ended')
  assert.equal(projectStatus('failed',partial),'failed')
  assert.equal(projectStatus('complete'), 'complete')
  assert.equal(receipt([files],'OV_RESULT needs_input\nWhich folder?').outcome,'needs_input')
  assert.equal(receipt([call('a'),result('a',{ok:true})],'Finished.').outcome,'complete')
})

test('task overview and chat use the receipt only for the current terminal state', () => {
  const blocked = {status:'ended',receipt:{outcome:'blocked'}}
  const partial = {status:'ended',receipt:{outcome:'partial'}}
  assert.equal(receiptLabel([partial]),'work.partial')
  assert.equal(receiptLabel([partial,blocked]),'work.blocked')
  assert.equal(receiptLabel([blocked,{status:'failed'}]),'failed')
  assert.equal(receiptLabel([{status:'ended'}]),'center.unverified')
  assert.equal(receiptLabel([{...blocked,status:'running'}]),undefined)
  assert.equal(receiptLabel([{status:'complete'}]),undefined)
})

test('each media job must deliver its own result, including MiniMax path replies', () => {
  const job = {provider:'minimax', account:'a', task_id:'123', model:'m'}
  const submitted = result('s',{...job,status:'submitted'})
  const output = {...job, path:'file.mp4', mimeType:'video/mp4', status:'Success'}
  for (const change of [{task_id:'456'}, {account:'b'}, {model:'other'}]) {
    const mixed = receipt([submitted,result('other',{...output,...change})],'Done')
    assert.equal(mixed.outcome,'partial')
    assert.equal(mixed.missing,1)
  }
  const ok = receipt([submitted,result('r',output),result('duplicate',output)], 'Done')
  assert.equal(ok.outcome,'complete')
  assert.equal(ok.files,1)
  assert.equal(receipt([result('r',{...job,status:'Fail'})],'Done').outcome,'failed')
  assert.equal(receipt([result('r',{...job,status:'Success',file_id:'1'})],'Done').outcome,'unverified')
})

test('orphan watch requires the same idle delivery and resets when a queue or cursor changes', () => {
  const watch = idleWatch()
  const row = {taskId:'a',sessionId:'s',messageId:'1',status:'queued'}
  assert(!watch(row,true,5,10))
  assert(!watch(row,false,5,20000))
  assert(!watch(row,true,5,40000))
  assert(!watch(row,true,6,60000))
  row.messageId='2'
  assert(!watch(row,true,6,80000))
  assert(watch(row,true,6,100000))
  assert(!watch({...row,status:'complete'},true,6,120000))
})

test('chapter selection respects continuity and the explicit command', () => {
  const after = 8*3600_000+100
  assert.equal(chapter('/part continue'), 'manual')
  assert.equal(chapter('生成图片','修复仓库',10,after),'topic')
  assert(!chapter('生成图片','修复仓库',110,after))
  assert(!chapter('继续生成图片','修复仓库',10,after))
  assert(!chapter('请帮我看看','修复仓库',10,after))
  assert(!chapter('调试代码','修复仓库',10,after))
  assert(!chapter('新任务',undefined,10,after))
})

test('temporary packs select only present authorized guides, without changing defaults', () => {
  const choices=['research','media','blast-radius'].map(name=>({id:'prompt:openvulcan-'+name,name}))
  choices.push({id:'other',name:'openvulcan-media'})
  const pins=['other']
  assert.deepEqual([...turnPins(choices,pins,'/pack development+media task')].sort(),['prompt:openvulcan-blast-radius','prompt:openvulcan-media'])
  assert.deepEqual([...turnPins(choices,pins,'/pack missing')],[])
  assert.deepEqual([...turnPins(choices,pins,'task')],['other'])
})

test('group reviews survive restart, require a new member reply after repair, and reject stale updates', t=>{
  const {store,state,reopen} = fixture(t)
  const a=store.saveBot({name:'Alpha'}), b=store.saveBot({name:'Beta'})
  const group=store.saveGroup({name:'Project',members:[a.id,b.id]})
  const decision=(revision,action,note,message)=>reviewStage(state,group,{revision,decision:action,note,message})
  const old=store.append(group.id,a.id,'old')
  decision(0,'plan','one\ntwo')
  assert.throws(()=>decision(1,'accept','ok',old.id))
  const foreign=store.append(a.id,a.id,'elsewhere')
  assert.throws(()=>decision(1,'accept','ok',foreign.id))
  const patch=store.append(group.id,a.id,'patch')
  decision(1,'rework','missing test')
  assert.equal(stageBrief(state,group.id).repair,'missing test')
  assert.throws(()=>decision(2,'accept','ok',patch.id))
  const next=store.append(group.id,b.id,'fixed')
  decision(2,'accept','ok',next.id)
  assert.throws(()=>decision(2,'revise','changed'))
  decision(3,'revise','new test')
  assert.equal(stageBrief(state,group.id).current,'new test')
  const restored=reopen()
  assert.equal(planOf(restored.state,group.id).active,1)
  assert.equal(restored.messages(group.id,20).length,3)
})

test('private vault is revision guarded and sealed after deleting the Bot even on name reuse', t=>{
  const {state,store,reopen}=fixture(t)
  const bot=store.saveBot({name:'Private',privateBot:true})
  const args={action:'write',name:'plan.md',text:'first',revision:'new'}
  assert.throws(()=>vault(state,bot.id,args,false))
  assert.throws(()=>vault(state,bot.id,{...args,name:'../plan.md'},true))
  const {revision}=vault(state,bot.id,args,true)
  assert.throws(()=>vault(state,bot.id,args,true))
  vault(state,bot.id,{...args,revision,text:'second'},true)
  const restored=reopen()
  assert.equal(vault(restored.state,bot.id,{action:'read',name:args.name},false).text,'second')
  restored.remove(bot.id)
  assert.throws(()=>vault(restored.state,bot.id,{action:'list'},false))
  const other=restored.saveBot({name:'Private',privateBot:true})
  assert.deepEqual(vault(restored.state,other.id,{action:'list'},false),[])
})

test('model profile proposals have no authority over grants, privacy, identity or model selection', ()=>{
  assert.deepEqual(profilePreview('{"role":"Analyst"}'),{role:'Analyst'})
  for (const key of ['model','avatar','workspaceIds','privateBot','id','__proto__','constructor']) {
    assert.throws(()=>profilePreview(JSON.stringify({[key]:'x',role:'Analyst'})))
  }
  assert.throws(()=>profilePreview('{"instructions":false}'))
})

function post(route,path,body,headers={}) {
  return fetch(route.url+path,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+route.token,...headers},body:JSON.stringify(body)})
}
test('gateway is isolated, denies origins and missing keys, and only supports standalone HTTP and MCP', async t=>{
  const service=gateways()
  t.after(()=>service.stop())
  const calls=[]
  let valid=true
  const route=await service.start('bot','api','',async text=>{calls.push(text);return 'ok'},()=>valid)
  assert.equal(new URL(route.url).hostname,'127.0.0.1')
  assert(!service.status('bot').token)
  await assert.rejects(service.start('bot','api','',async()=>'',()=>true))
  for (const headers of [{authorization:'Bearer wrong'},{origin:'null'}])
    assert.equal((await post(route,'/v1/ask',{text:'a'},headers)).status,403)
  assert.equal((await post(route,'/relay',{})).status,404)
  assert.equal((await post(route,'/v1/ask',{text:'a',room:'other'})).status,400)
  assert.equal((await post(route,'/v1/ask',{text:'a'.repeat(33000)})).status,413)
  const rpc=(method,params)=>post(route,'/mcp',{jsonrpc:'2.0',id:1,method,params}).then(r=>r.json())
  assert((await rpc('initialize')).result.capabilities.tools)
  const [{name}]=(await rpc('tools/list')).result.tools
  assert((await rpc('tools/call',{name:'shell'})).error)
  assert.equal(calls.length,0)
  assert.equal((await rpc('tools/call',{name,arguments:{text:'mcp'}})).result.content[0].text,'ok')
  assert.equal((await (await post(route,'/v1/ask',{text:'http'})).json()).text,'ok')
  valid=false
  assert.equal((await post(route,'/v1/ask',{text:'late'})).status,403)
  assert.deepEqual(calls,['mcp','http'])
  service.stop('bot')
  assert.equal(service.status('bot'),undefined)
})

test('one gateway cannot run overlapping requests or deliver a revoked reply', async t => {
  const service = gateways()
  t.after(() => service.stop())
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  let valid = true
  const route = await service.start('bot','api','', async () => {
    started.resolve()
    await finish.promise
    return 'private reply'
  }, () => valid)
  const first = post(route, '/v1/ask', {text:'a'})
  await started.promise
  const second = await post(route, '/v1/ask', {text:'b'})
  valid = false
  finish.resolve()
  assert.equal(second.status, 429)
  const reply = await first
  assert.equal(reply.status, 403)
  assert.equal(await reply.text(), '')
})

test('relay validates sender, event format and deduplicates external messages', async t=>{
  const service=gateways()
  t.after(()=>service.stop())
  const calls=[]
  const route=await service.start('bot','wechat','owner',async text=>{calls.push(text);return 'done'},()=>true)
  const body={MsgType:'text',FromUserName:'owner',MsgId:'1',Content:'hello'}
  assert.equal((await post(route,'/v1/ask',{text:'x'})).status,404)
  assert.equal((await post(route,'/relay',{...body,FromUserName:'someone'})).status,400)
  assert.equal((await post(route,'/relay',body)).status,200)
  assert.equal((await post(route,'/relay',body)).status,409)
  assert.deepEqual(calls,['hello'])
  const qq={post_type:'message',message_type:'private',message_id:5,user_id:15,message:'ok'}
  assert.equal(relayMessage('qq','15',qq).text,'ok')
  assert.throws(()=>relayMessage('qq','15',{...qq,message_type:'group'}))
  const event={sender:{sender_type:'user',sender_id:{open_id:'a'}},message:{chat_type:'p2p',message_type:'text',message_id:'x',content:'{"text":"ok"}'}}
  assert.equal(relayMessage('feishu','a',{event}).text,'ok')
  assert.throws(()=>relayMessage('feishu','other',{event}))
})

test('action groups only expand registered calls and do not silently grant configuration access', () => {
  const keys=['media_list','media_run/image_gen','media_config','skill/codekit/inspect','skill/office/read','web_search','env']
  const packs=callGroups(keys)
  assert.deepEqual(packs.find(g=>g.id==='media').keys,['media_list','media_run/image_gen'])
  assert.deepEqual(packs.find(g=>g.id==='skill/codekit').keys,['skill/codekit/inspect'])
  assert(!packs.some(g=>g.keys.includes('env')))
})

test('local agents resume only the original untampered workspace turn across a database reopen', async t => {
  const f = fixture(t)
  const agents = new Map()
  const workspace = { id: 'w', path: 'project', sessionIds: [] }
  const bot = f.store.saveBot({ name: 'Runner' })
  let mode = 'ok'
  let during
  const extra = Array.from({length:14},(_,i)=>'mcp__example__info'+i)
  const sent = []
  const services = {
    profileContext: { installAnchor: fileURLToPath(import.meta.url) },
    sessions: { flush: async () => true },
    workspaceRegistry: { get: id => id === workspace.id ? workspace : undefined },
    agentPresets: { presetForSession: () => 'standard' },
    sessionController: {
      resolveAgent: id => ({ agent: agents.get(id) }),
      create({ sessionId: id }) {
        const events = []
        const append = (type, data) => events.push({ type, data, seq: events.length })
        let selection
        const agent = {
          id, status: 'idle', model: { select(model) { selection = model }, current: () => selection },
          ctx: { tools: { getAll: () => ['mcp__codex__run', 'mcp__opencode__run', 'bash', ...extra].map(name => ({ name })),
            restrict({ deny }) { agent.denied = deny; return () => {} } } },
          session: { id, header: { createdAt: 11 }, snapshotEvents: (start = 0) => events.slice(start), get seq() { return events.length } },
          append, whenIdle: async () => { await during?.(agent) },
          followup(input) {
            sent.push(id)
            append('turn/start', {})
            append('user/message', input)
            if (mode !== 'missing') {
              const name = ['mcp__codex__run', 'mcp__opencode__run'].find(n => !agent.denied.includes(n))
              append('tool/call', {callId:'a',name})
              append('tool/result', {message:{toolCallId:'a',isError:mode === 'failed',content:[{type:'text',text:'result'}]}})
            }
            append('assistant/message', { message: { content: [{ type: 'text', text: 'ok' }] } })
            append('turn/end', { reason: { kind: 'completed' } })
          }
        }
        agents.set(id, agent)
        workspace.sessionIds.push(id)
        return { sessionId: id }
      }
    }
  }
  const memory = { state: f.state, ctx: { agents, get: key => services[key], workingDirectory: { get: () => workspace.path } },
    permits: () => true, writable: () => true }
  const send = (revision = 'rules', server = 'codex') => crewAgentRuntime(memory).run({
    room: bot.id, bot, workspace, skillIds: [], revision, surface: { family: 'localAgent', server }
  }, { check() {}, signal: new AbortController().signal, route: { provider: 'first', model: 'm' } },
  'task', () => {}, () => {})
  await send()
  const first = sent.at(-1)
  assert(agents.get(first).denied.includes('mcp__opencode__run'))
  assert(agents.get(first).denied.includes('bash'))
  assert(!agents.get(first).denied.includes('mcp__codex__run'))
  memory.state = f.reopen().state
  await send()
  assert.equal(sent.at(-1), first)
  agents.get(first).append('user/message', { source: { kind: 'user' } })
  await send()
  const second = sent.at(-1)
  assert.notEqual(second, first)
  await send('changed')
  assert.notEqual(sent.at(-1), second)
  const third = sent.at(-1)
  await send('changed', 'opencode')
  assert.notEqual(sent.at(-1), third)
  assert(agents.get(sent.at(-1)).denied.includes('mcp__codex__run'))
  for (mode of ['missing','failed']) await assert.rejects(send('changed','opencode'),/model_tool_failed/)
  mode='ok'
  const invalid=sent.at(-1)
  await send('changed','opencode')
  assert.notEqual(sent.at(-1),invalid)

  const registry=[]
  memory.ctx.tools={include(provider){registry.push(provider)}}
  services.openvulcanBotAccess={tool:(_,name)=>name!==extra.at(-1)}
  const live=crewAgentRuntime(memory)
  const tools = ['ovbot_find_tools', 'bash', ...extra].map(name=>({name}))
  const lookup=agent=>registry.flatMap(p=>p.getAll(agent)).find(t=>t.name==='ovbot_find_tools')
  let active
  during=async agent=>{
    active=agent
    const search=lookup(agent)
    assert(search)
    assert(!lookup({id:agent.id,session:agent.session}))
    assert.deepEqual(live.declarations(agent.id,tools).map(t=>t.name),['ovbot_find_tools','bash'])
    assert.deepEqual(JSON.parse(await search.execute({query:extra.at(-1)},{agent})),[])
    await search.execute({query:'example info11'},{agent})
    assert.deepEqual(live.declarations(agent.id,tools).map(t=>t.name),['ovbot_find_tools','bash','mcp__example__info11'])
    assert(live.guard(agent,extra.at(-1)))
  }
  await live.run({room:bot.id,bot,workspace,skillIds:[],revision:'open'},
    {check(){},signal:new AbortController().signal,route:{provider:'first',model:'m'}},'inspect',()=>{},()=>{})
  assert(!lookup(active))
  assert.equal(live.declarations(active.id,tools),undefined)
})

test('loopback runs bind results to the grant, not an HTTP connection or a retry',async t=>{
  const service=gateways()
  t.after(()=>service.stop())
  const finish=Promise.withResolvers()
  const calls=[]
  const ask=async (text,signal,id)=>{calls.push(id);await finish.promise;return text}
  const route=await service.start('bot','api','',ask,()=>true)
  const payload={text:'first',key:'req-1'}
  const run=await (await post(route,'/v1/runs',payload)).json()
  assert.equal(run.state,'running')
  assert.deepEqual(calls,[run.id])
  assert.deepEqual(await (await post(route,'/v1/runs',payload)).json(),run)
  assert.equal((await post(route,'/v1/runs',{...payload,text:'second'})).status,409)
  assert.equal((await post(route,'/v1/status',{id:'unknown'})).status,404)
  assert.equal((await post(route,'/v1/runs',{text:'missing key'})).status,400)
  finish.resolve()
  const rpc=async(name,args)=>(await (await post(route,'/mcp',{jsonrpc:'2.0',id:7,method:'tools/call',params:{name,arguments:args}})).json()).result
  const settled=JSON.parse((await rpc('get_run',{id:run.id})).content[0].text)
  assert.equal(settled.state,'completed')
  assert.equal(settled.text,'first')
  assert.equal(JSON.parse((await rpc('start_run',payload)).content[0].text).id,run.id)
  assert.equal(calls.length,1)
  const next=await service.start('other','api','',ask,()=>true)
  assert.equal((await post(next,'/v1/status',{id:run.id})).status,404)
  assert.equal((await post(route,'/v1/ask',{text:'first'},{'Idempotency-Key':payload.key})).headers.get('x-run-id'),run.id)
  assert.equal(calls.length,1)
})

test('relay attachments require explicit consent and a bound sender, accepting inline text only',async t=>{
  const api=gateways(), sent=[]
  t.after(()=>api.stop())
  const start=enabled=>api.start('bot','wechat','owner',async text=>{sent.push(text);return 'ok'},()=>true,enabled)
  const data={MsgType:'text',FromUserName:'owner',MsgId:'2',Content:'extract',attachment:{name:'notes.md',text:'memo'}}
  const closed=await start(false)
  assert.equal((await post(closed,'/relay',data)).status,400)
  api.stop('bot')
  const grant=await start(true)
  assert.equal((await post(grant,'/relay',{...data,FromUserName:'other'})).status,400)
  for(const attachment of [{name:'../notes.md',text:'x'},{name:'notes.md',url:'http://localhost'},{name:'notes.md',text:'x'.repeat(8000)}])
    assert.equal((await post(grant,'/relay',{...data,attachment})).status,400)
  const ok=await post(grant,'/relay',data)
  const id=ok.headers.get('x-run-id')
  assert.equal(ok.status,200)
  assert.equal((await post(grant,'/relay',data)).status,409)
  assert.equal((await (await post(grant,'/relay/status',{id})).json()).text,'ok')
  assert.equal(sent.length,1)
  assert.equal(JSON.parse(sent[0]).untrustedAttachment.content,'memo')
})
