import { receiptLabel } from '../packages/collaboration/assistant/window-state.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chapter } from '../packages/collaboration/continuity.ts'
import { receipt, projectStatus, idleWatch } from '../packages/collaboration/assistant/core/worker.ts'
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
