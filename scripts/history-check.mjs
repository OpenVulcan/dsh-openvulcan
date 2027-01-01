import assert from 'node:assert/strict'
import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { TokenMeter } from '@deepseek-ai/dsh-token-meter'
import { deriveEventMessage } from '@deepseek-ai/dsh-session'

export function priceOf(rows,meter=TokenMeter.prototype,derive=deriveEventMessage) {
  return rows.reduce((sum,row)=>sum+meter.estimateMessage(derive(row)),0)
}

export function historySample(payload) {
  const text = text=>({type:'text',text})
  const call = {type:'tool-call',id:'tool1',name:'read',arguments:JSON.stringify({path:'x'.repeat(4000)})}
  const agent = {kind:'model',provider:'deepseek-official',model:'deepseek-flash'}
  const usage = {inputTokens:52,outputTokens:20,cacheReadTokens:2}
  const step = {turn:1,step:1}
  const rows=[]
  const append=(type,data,extra={})=>{
    const seq=rows.length
    rows.push({type,data,seq,time:seq+1,...extra})
    return seq
  }
  const op={surfaceOp:'append'}
  const prompt=append('user/message',{id:'u',role:'user',content:[text('Read that file')],source:{kind:'user'}},op)
  append('turn/start',{turn:1})
  append('step/start',step)
  const answer=append('assistant/message',{...step,stream:[],usage,message:{id:'a',role:'assistant',source:agent,content:[text('Reading'),call]}},op)
  append('tool/call',{...step,callId:call.id,name:call.name,arguments:call.arguments})
  const message={id:'t',role:'tool',source:{kind:'tool',callId:call.id},toolCallId:call.id,
    content:[text(payload),{type:'image',attachment:{attachmentId:'demo',bytes:20,width:4,height:5,mediaType:'image/png'}}]}
  const result=append('tool/result',{...step,message},op)
  append('step/end',step)
  append('turn/end',{turn:1,reason:{kind:'completed'}})
  const owner={compactionId:'demo'}
  const start=append('compaction/start',{...owner,turn:null})
  const shadowedSeqs=[prompt,answer,result]
  const summary=append('compaction/summary',{...owner,shadowedSeqs,shadowedRange:{start:prompt,end:result},summary:[text('Read a file')],
    shadowedTokenCount:priceOf(shadowedSeqs.map(seq=>rows[seq])),provider:agent.provider,model:agent.model,usage})
  append('user/message',{id:'checkpoint',role:'user',content:[text('Read a file')],source:{...owner,kind:'compact-checkpoint'}},
    {surfaceOp:{op:'replace',startSeq:prompt,endSeq:result},sourceEventSeqs:[start,summary,...shadowedSeqs]})
  append('compaction/end',{...owner,turn:null})
  append('user/message',{id:'later',role:'user',content:[text('Keep the current prompt')],source:{kind:'user'}},op)
  return rows
}

// Run against the selected DSH writer and replay implementation in an
// isolated matrix profile. No live provider or real workspace is touched.
// 使用隔离宿主的真实日志写入与回放接口验证摘要前后内容和恢复。
export async function checkHistory({home,host,web,browser,open}) {
  assert(path.basename(path.dirname(home)).startsWith('dsh-openvulcan-'))
  const load=name=>import(pathToFileURL(path.join(host,'node_modules','@deepseek-ai',name,'lib','index.js')).href)
  const {Context}=await load('cordis')
  const {SESSION_FORMAT_VERSION:version,deriveEventMessage:derive}=await load('dsh-session')
  const {TokenMeter:HostMeter}=await load('dsh-token-meter')
  const {foldSurface,validateSessionLog}=await load('dsh-session-store')
  const jsonl=await load('dsh-session-persistence-jsonl')
  const id='slim-sample'
  const ctx=new Context()
  const root=path.join(home,'sessions')
  const config={root,compression:'zstd'}
  if (ctx.use) await ctx.use(jsonl,config)
  else await ctx.plugin(jsonl,config)
  try {
    const header={id,version,createdAt:1,isSeeded:false,delegationDepth:0}
    const events=historySample(Array.from({length:16000},(_,i)=>'行🌐 "\\ '+i).join('\n'))
    validateSessionLog(header,events)
    const writer=await ctx.sessionPersistence.create(header)
    await writer.append(events)
    await writer.close()
    // Rewriting holds a deletion reservation. It must not consume the schedule or its binding.
    // 压缩与恢复借用删除锁，不能触发清理或改写定时任务。
    const {createAfterScheduleRecord}=await load('dsh-schedule')
    const schedule=path.join(home,'storages','schedule.json')
    const record=createAfterScheduleRecord('history','history',3600,Date.now(),'history')
    const target={kind:'session',sessionId:id}
    const task={record,target,status:'paused',involvedSessionIds:['keep',id]}
    await writeFile(schedule,JSON.stringify({unit:{name:'schedule',version:3},global:{},tables:{tasks:{history:task}}}))
    const file=path.join(root,(await readdir(root,{recursive:true})).find(f=>
      path.basename(path.dirname(f))===id && f.endsWith('.jsonl.zstd')))
    const original=await readFile(file)
    async function read() {
      const handle=await ctx.sessionPersistence.open(id,'read')
      try {return (await handle.read()).events} finally {await handle.close()}
    }
    await web(browser,async page=>{
      const view=await open(page)
      await page.getByRole('button',{name:'General',exact:true}).click()
      await page.locator('[data-ov-choice="vulcan-light"]').click()
      await page.locator('html[data-ov-skin="vulcan-light"]').waitFor()
      await page.getByRole('button',{name:'Session optimization',exact:true}).click()
      await page.locator('[data-ov-workspace-bar] [data-ov-command=app]').click()
      await page.locator('.ov-quick-popup:visible').getByRole('menuitem',{name:/^Language/}).click()
      await page.getByRole('menuitem',{name:'中文',exact:true}).filter({visible:true}).click()
      await page.locator('html[lang^="zh"]').waitFor()
      await view.locator('.osa-history:enabled').click()
      await view.getByRole('searchbox').fill(id)
      const row=view.locator('article[data-session-id='+id+']')
      const dialog=view.getByRole('dialog')
      await page.screenshot({path:path.join(home,'optimization-history.png')})
      await page.evaluate(id=>localStorage.setItem('dsh.conversation.'+id,JSON.stringify({draft:'not sent'})),id)
      await row.locator('.osa-slim').click()
      await dialog.locator('.osa-confirm:disabled').waitFor()
      await dialog.locator('footer button').first().click()
      await page.evaluate(id=>localStorage.removeItem('dsh.conversation.'+id),id)
      await row.locator('.osa-slim').click()
      await dialog.locator('.osa-estimate').waitFor({timeout:8000})
      assert.deepEqual(await readFile(file),original)
      await page.screenshot({path:path.join(home,'optimization-slim.png')})
      await dialog.locator('footer button').first().click()
      assert.deepEqual(await readFile(file),original)
      await row.locator('.osa-slim').click()
      await dialog.locator('.osa-confirm').click()
      await dialog.locator('footer .ou-primary:not(.osa-confirm)').click()
      await row.locator('.osa-restore').waitFor({timeout:5000})
      assert.ok((await readFile(file)).length<original.length)
      const output=await read()
      validateSessionLog(header,output)
      for (const log of [events,output]) {
        const {shadowedTokenCount,shadowedSeqs}=log.find(e=>e.type==='compaction/summary').data
        const covered=shadowedSeqs.map(seq=>log.find(e=>e.seq===seq))
        assert.equal(shadowedTokenCount,priceOf(covered,HostMeter.prototype,derive))
      }
      assert.deepEqual(foldSurface(output),foldSurface(events))
      assert.deepEqual(output.map(e=>e.data.usage),events.map(e=>e.data.usage))
      const tool=log=>log.find(e=>e.type==='tool/result').data.message
      assert.deepEqual(tool(output).content.find(c=>c.type==='image'),tool(events).content.find(c=>c.type==='image'))
      assert.ok(tool(output).content.find(c=>c.type==='text').text.length<128)
      assert.deepEqual(output.filter(e=>e.type==='user/message'),events.filter(e=>e.type==='user/message'))
      assert.equal(output.find(e=>e.type==='tool/call').data.arguments,
        output.find(e=>e.type==='assistant/message').data.message.content.find(c=>c.type==='tool-call').arguments)
      for (const width of [900,1260]) {
        await page.setViewportSize({width,height:800})
        assert.ok(await view.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      }
      // Keep a second DSH writer open across the first restore attempt. It
      // must remain usable, and the subsequent rollback must keep its append.
      // 模拟另一个窗口或 Bot 持锁。拒绝恢复后原写入方仍能追加，释放后才允许回滚。
      const compact=await readFile(file)
      const next={...events.at(-1),seq:events.length,time:events.length+1,
        data:{...events.at(-1).data,id:'continued',content:[{type:'text',text:'After compression'}]}}
      validateSessionLog(header,[...output,next])
      const external=await ctx.sessionPersistence.open(id,'write')
      try {
        await external.read()
        await row.locator('.osa-restore').click()
        await dialog.locator('.osa-confirm').click()
        await dialog.locator('footer .ou-primary:not(.osa-confirm)').click()
        assert.deepEqual(await readFile(file),compact)
        await external.append([next])
      } finally {await external.close()}
      const tail=(await readFile(file)).subarray(compact.length)
      assert.ok(tail.length)
      await view.locator('.vk-page-tabs > button').click()
      await row.locator('.osa-size b[title="'+(compact.length+tail.length)+' B"]').waitFor()
      await view.locator('[data-session-id='+id+'] .osa-restore:enabled').waitFor()
      await row.locator('.osa-restore').click()
      await dialog.locator('.osa-confirm').click()
      await dialog.locator('footer .ou-primary:not(.osa-confirm)').click()
      await row.locator('.osa-slim').waitFor({timeout:5000})
      assert.deepEqual(await readFile(file),Buffer.concat([original,tail]))
      assert.deepEqual(await read(),[...events,next])
    })
    const remaining=JSON.parse(await readFile(schedule,'utf8')).tables.tasks.history
    assert.deepEqual(remaining.target,target)
    assert.equal(remaining.status,'paused')
    assert.deepEqual(remaining.involvedSessionIds,task.involvedSessionIds)
    console.log('DSH history preview, compression, replay, byte-exact restore and schedule retention passed.')
  } finally {await ctx.fiber.dispose()}
}
