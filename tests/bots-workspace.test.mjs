import * as sdk from '@deepseek-ai/dsh-llm'
import { hostModel } from '../packages/collaboration/assistant/core/model.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dockStatus, fitBox, funnel, miniBox, resizeBox, windowState } from '../packages/collaboration/assistant/window-state.js'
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
  ui.minimize()
  assert.equal(ui.get().mode,'mini')
  unsubscribe()
  const geometry = { top:true, box:{left:10,top:48,width:854,height:600},mini:{left:true,top:210} }
  ui.set({...geometry,unread:true,maximized:true})
  assert.deepEqual(JSON.parse(saved), geometry)
  assert.deepEqual(windowState(device).get(),{...geometry,mode:'hidden',unread:false,maximized:false})
  assert.equal(changes,2)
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
