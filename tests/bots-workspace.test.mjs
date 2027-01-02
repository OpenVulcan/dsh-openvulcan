import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { attachReplyFiles } from '../packages/collaboration/assistant/core/cobot-files.ts'
import * as sdk from '@deepseek-ai/dsh-llm'
import { hostModel } from '../packages/collaboration/assistant/core/model.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createDrafts } from '../packages/collaboration/assistant/drafts.js'
import { consumeEscape, dockStatus, fitBox, funnel, miniBox, resizeBox, windowState } from '../packages/collaboration/assistant/window-state.js'
import { assistantSample } from '../packages/collaboration/bot-model.ts'

test('Bots persists placement but starts hidden with no conversation preview', () => {
  let saved
  const device = () => ({ getItem: () => saved, setItem: (_, value) => { saved = value } })
  const ui = windowState(device)
  let changes = 0
  const unsubscribe = ui.subscribe(() => changes++)
  ui.open()
  ui.open()
  assert.equal(changes,1)
  ui.close()
  assert.equal(ui.get().mode,'mini')
  unsubscribe()
  const geometry = { top:true, hideOnClose:false, box:{left:10,top:48,width:854,height:600},mini:{left:true,top:210} }
  ui.set({...geometry,unread:true,maximized:true})
  assert.deepEqual(JSON.parse(saved), geometry)
  assert.deepEqual(windowState(device).get(),{...geometry,mode:'hidden',unread:false,maximized:false})
  assert.equal(changes,2)
  ui.set({ hideOnClose:true, status:'running', count:3 })
  const restored = windowState(device)
  assert.equal(restored.get().status,undefined)
  restored.open()
  restored.close()
  assert.equal(restored.get().mode,'hidden')
  restored.open()
  restored.minimize()
  assert.equal(restored.get().mode,'mini')
  restored.hide()
  assert.equal(restored.get().mode,'hidden')
  saved = '{"hideOnClose":"true"}'
  assert.equal(windowState(device).get().hideOnClose,false)
  saved = '{'
  assert.equal(windowState(device).get().top,false)
  const blocked = windowState(() => { throw Error('no storage') })
  blocked.set({top:true})
  blocked.open()
  blocked.hide()
  assert.equal(blocked.get().mode,'hidden')
})

test('Bots drag, resize and mini snap preserve the viewport and avoid shell bars', () => {
  for (const area of [{left:8,top:40,width:1350,height:850},{left:0,top:48,width:315,height:280}]) {
    const start = fitBox(area)
    assert.deepEqual(fitBox(area,start,true), area)
    const right = area.left + area.width, bottom = area.top + area.height
    for (const edge of ['','n','ne','e','se','s','sw','w','nw']) for (const delta of [-2000,2000]) {
      const box = resizeBox(area,start,edge,delta,delta)
      assert(box.left>=area.left && box.top>=area.top)
      assert(box.width>0 && box.height>0 && box.left+box.width<=right && box.top+box.height<=bottom)
      if (edge.includes('w')) assert.equal(box.left+box.width,start.left+start.width)
      if (edge.includes('n')) assert.equal(box.top+box.height,start.top+start.height)
    }
    const chip = {width:148,height:48}
    assert.deepEqual(miniBox(area,chip),{left:right-chip.width,top:bottom-chip.height})
    const mini = miniBox(area,chip,{left:true,top:-500})
    assert.deepEqual(mini,{left:area.left,top:area.top})
    const frames = funnel(start,{...mini,...chip})
    assert.equal(frames.at(-1).opacity,0)
    assert(!/NaN|Infinity/.test(JSON.stringify(frames)))
  }
})

test('minimized Bots ranks delegated tasks, pending replies and the selected room without message content', () => {
  const data = {enabled:true, nickname:'Owner', preview:{text:'private preview',at:6}, crew:{recent:[
    {room:'editor',bots:[{name:'Editor'}],running:false,at:2,text:'private message',taskState:'resuming',activeCount:2},
    {room:'team',group:{name:'Team',members:['editor']},bots:[{name:'Editor'}],running:true,at:4},
  ]}}
  const active = dockStatus(data,false,'editor')
  assert.equal(active.count,3)
  assert.equal(active.rows[0].name,'Editor')
  assert.equal(active.rows[0].status,'running')
  assert.equal(active.rows[0].taskState,'resuming')
  assert.equal(active.rows[1].name,'Team')
  assert.equal(active.rows[1].at,undefined)
  assert.equal(active.rows[0].at,2)
  assert(!JSON.stringify(active).includes('private'))
  data.crew.recent[1].attentionCount = 1
  const waiting = dockStatus(data,true,'editor')
  assert.equal(waiting.status,'waiting')
  assert.equal(waiting.count,1)
  assert.equal(waiting.rows[0].room,'team')
  assert.equal(dockStatus({...data,enabled:false},true).rows.length,0)
})

test('mini status prioritizes pending approvals and failures over ordinary background work', () => {
  const data = {enabled:true,crew:{recent:[{running:true},{running:false}]}}
  assert.equal(dockStatus().status,'connecting')
  assert.equal(dockStatus({enabled:false}).status,'paused')
  assert.equal(dockStatus(data).count,1)
  assert.equal(dockStatus({...data,activeCount:2},true).count,3)
  data.reply = {kind:'replyFailed'}
  assert.equal(dockStatus(data,true).status,'failed')
  assert.equal(dockStatus({...data,waitingCount:2},true).status,'waiting')
  assert.equal(dockStatus({enabled:true},true).status,'unread')
  assert.equal(dockStatus({enabled:true},false).status,'idle')
})

test('standalone memory calls never inherit a Bot category or a private identifier', () => {
  const origin = {bot:'a',room:'b',run:'private-identifier'}
  const sample = (kind, fields={}) => assistantSample({model:'m',provider:'p'},1,
    {inputTokens:11,outputTokens:2,totalTokens:13},true,{...origin,...fields},kind)
  for (const kind of ['organize','extract','clean']) {
    const row = sample(kind)
    assert.equal(row.source,'memory')
    assert.equal(row.botKind,undefined)
    assert.equal(row.botRef,undefined)
    assert.equal(row.total,13)
  }
  assert.equal(sample('chat').botKind,'botGroup')
  assert.equal(sample('chat',{purpose:'followup'}).botKind,'botAutomation')
  assert.equal(sample('chat',{purpose:'followup',task:'t'}).botKind,'botTask')
  assert.equal(sample('chat',{bot:'system'}).botKind,'botService')
  assert(!JSON.stringify(sample('chat')).includes(origin.run))
})

test('memory inference projects a single reported sample with separate timing and no prompt content', async () => {
  const samples = []
  const llm = { async *stream() {
    yield {type:'block-start',index:0,blockType:'text'}
    yield {type:'text-delta',index:0,text:'{}'}
    yield {type:'block-end',index:0,block:{type:'text',text:'{}'}}
    yield {type:'usage',usage:{inputTokens:20,cacheReadTokens:5,outputTokens:6}}
    yield {type:'finish',reason:{kind:'stop'}}
  }}
  const model = hostModel({get:key=>key==='llm' && llm}, sdk, (route,time,usage,ok,origin,kind,timing) =>
    samples.push({...assistantSample(route,time,usage,ok,origin,kind),...timing}))
  assert.deepEqual(await model({kind:'extract',route:{provider:'p',model:'m'},scope:'global',
    system:'private',input:{source:'private'},signal:new AbortController().signal,check(){}}),{})
  assert.equal(samples.length,1)
  const [row] = samples
  assert.equal(row.source,'memory')
  assert.equal(row.total,31)
  assert.equal(row.read,5)
  assert(row.latency>=0 && row.estimatedContext>0)
  assert(!JSON.stringify(row).includes('private'))
})

test('Bot Markdown keeps original delegate keys for drive paths and refuses links outside granted workspaces', t=>{
  const root = mkdtempSync(join(tmpdir(),'ov-files-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const path = join(root,'review file.ts')
  writeFileSync(path,'ok')
  const key = (process.platform==='win32'?'/':'') + path.replaceAll('\\','/')
  const encoded = key.replaceAll(' ', '%20')
  const message = {
    text:'[line](<'+encoded+'#L20-L24>) [column](<'+encoded+':20:3>) [same](<'+encoded+'#L42>)',
  }
  attachReplyFiles(message,[root,join(root,'other')],join(root,'private'))
  assert.deepEqual(message.replyFiles,{paths:[[key,path]],unavailable:false})
  const doc=join(root,'test deck.pptx')
  writeFileSync(doc,'fixture')
  const report={text:'[deck](test%20deck.pptx)'}
  attachReplyFiles(report,[root],join(root,'private'),[{sessionId:'s/1',root,worktree:false}])
  assert.equal(new Map(report.replyFiles.previews).get('test deck.pptx'),
    'dsh-resource://file/session/s%2F1/'+doc.replaceAll('\\','/').replaceAll(' ','%20'))
  const standalone={text:report.text}
  attachReplyFiles(standalone,[root],join(root,'private'))
  assert(!standalone.replyFiles.previews)
  const denied={...message,replyFiles:undefined}
  attachReplyFiles(denied,[join(root,'other')],join(root,'private'))
  assert.deepEqual(denied.replyFiles,{paths:[],unavailable:true})
  const mixed={text:message.text+' [blocked](<'+encoded.replace('review%20file.ts','.env')+'>) [url](https://example.org)',replyFiles:undefined}
  writeFileSync(join(root,'.env'),'fixture')
  attachReplyFiles(mixed,[root],join(root,'private'))
  assert.deepEqual(mixed.replyFiles,{paths:[[key,path]],unavailable:true})
})

test('A pending draft survives remount, stays isolated and keeps new edits after acceptance', async () => {
  const drafts = createDrafts()
  const first = { text: 'original', files: [], images: [] }
  const next = { ...first, text: 'another draft' }
  const gate = Promise.withResolvers()
  const ids = []
  drafts.write('main', first)
  drafts.write('other', first)
  const sent = drafts.send('main', first, id => { ids.push(id); return gate.promise })
  assert.equal(drafts.read('main').pending.requestId, ids[0])
  assert.equal(await drafts.send('main', drafts.read('main').draft, () => assert.fail()), false)
  assert(await drafts.send('other', first, id => ids.push(id)))
  assert.equal(new Set(ids).size, 2)
  drafts.write('main', next)
  gate.resolve()
  assert(await sent)
  assert.equal(drafts.read('main').draft, next)
  assert.equal(await drafts.send('main', first, () => assert.fail()), false)
  assert(await drafts.send('main', next, id => ids.push(id)))
  assert.equal(drafts.read('main').draft.text, '')
  assert.equal(new Set(ids).size, 3)
})

test('Retry retains the id only for the unedited draft and an old connection cannot erase a new draft', async () => {
  const drafts = createDrafts()
  const draft = { text: 'message', files: [], images: [], announceOnly: true }
  const ids = []
  const submit = cb => drafts.send('group', drafts.read('group').draft, id => { ids.push(id); return cb() })
  drafts.write('group', draft)
  assert.equal(await submit(() => { throw new Error('ack lost') }), false)
  assert(drafts.read('group').error)
  assert(await submit(() => {}))
  assert.equal(ids[0], ids[1])
  drafts.write('group', draft)
  const gate = Promise.withResolvers()
  const old = submit(() => gate.promise)
  drafts.reset()
  drafts.write('group', draft)
  gate.resolve()
  assert.equal(await old, false)
  assert.equal(drafts.read('group').draft, draft)
  assert(await submit(() => {}))
  assert.equal(new Set(ids).size, 3)
})

test('Escape is owned by one layer and leaves menus, child dialogs and composition alone', () => {
  let count = 0
  const close = () => count++
  const event = { key: 'Escape', target: {closest: () => null},
    preventDefault() { this.defaultPrevented = true }, stopPropagation() { this.stopped = true } }
  for (const ignored of [{key:'Enter'}, {keyCode:229}, {nativeEvent:{isComposing:true}}, {target:{closest:()=>({})}}])
    consumeEscape({...event,...ignored}, close)
  assert.equal(count, 0)
  consumeEscape(event, close)
  consumeEscape(event, close)
  assert.equal(count, 1)
  assert(event.stopped)
})
