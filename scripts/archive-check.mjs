import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Seed only the fresh matrix profile, with the actual DSH JSONL writer while
// the Web process is stopped. No inference or user profile is involved.
// 仅在矩阵创建的空白测试目录中，通过真实宿主写入模拟会话。此时 Web 已退出。
export async function seed(home, host, {emptySessions = false} = {}) {
  const file = path.join(home,'storages','workspace.json')
  const state = JSON.parse(await readFile(file,'utf8'))
  const project = state.tables.workspaces[state.global.defaultWorkspaceId]
  const cwd = state.tables.environments[project.defaultEnvironmentId].resources[0].path
  assert(path.basename(path.dirname(home)).startsWith('dsh-openvulcan-'))
  assert(path.resolve(cwd).startsWith(path.resolve(home)+path.sep))
  assert.deepEqual(state.global.archivedSessionIds,[])
  const load = name => import(pathToFileURL(path.join(host,'node_modules','@deepseek-ai',name,'lib','index.js')).href)
  const {Context} = await load('cordis')
  const {SESSION_FORMAT_VERSION:version} = await load('dsh-session')
  const jsonl = await load('dsh-session-persistence-jsonl')
  const ctx = new Context()
  const config = {root:path.join(home,'sessions'),compression:'zstd'}
  if (ctx.use) await ctx.use(jsonl,config)
  else await ctx.plugin(jsonl,config)
  try {
    for (const [id,title,age,origin] of [
      ['root','Prototype review',120], ['side','Related discussion',120,'side'],
      ['keep','Current notes',1], ['restore','Release notes',60],
    ]) {
      const time = Date.now()-age*86400000
      const header = {id,version,cwd,createdAt:time,isSeeded:false,...origin && {origin,parentSession:'root'}}
      const handle = await ctx.sessionPersistence.create(header)
      const message = {id:'answer',role:'assistant',content:[{type:'text',text:'Test'}],
        source:{kind:'model',provider:'deepseek-official',model:'deepseek-flash'}}
      await handle.append([
        {type:'session/title',data:{title,messageSeqs:[],source:{kind:'user'}}},
        {type:'turn/start',data:{turn:1}},
        {type:'step/start',data:{turn:1,step:1}},
        {type:'assistant/message',surfaceOp:'append',data:{turn:1,step:1,message,stream:[],
          usage:{inputTokens:100,outputTokens:20,cacheReadTokens:30}}},
        {type:'step/end',data:{turn:1,step:1}},
        {type:'turn/end',data:{turn:1,reason:{kind:'completed'}}},
      ].map((event,seq)=>({...event,seq,time:time+seq})))
      await handle.close()
      if (!origin) {
        project.sessionIds.push(id)
        state.global.archivedSessionIds.push(id)
      }
    }
    if (emptySessions) {
      for (const id of ['blank-project','blank-ungrouped','blank-changed','blank-draft']) {
        const time = Date.now()
        const handle = await ctx.sessionPersistence.create({id,version,cwd,createdAt:time,isSeeded:false})
        await handle.append([{type:'model/selection',seq:0,time,data:{provider:'deepseek-official',model:'deepseek-flash'}}])
        await handle.close()
        if (id!=='blank-ungrouped') project.sessionIds.push(id)
      }
    }
    await writeFile(file,JSON.stringify(state))
    if (!emptySessions) {
      const { createAfterScheduleRecord } = await load('dsh-schedule')
      const tasks = {}
      for (const [id,target,pending,status='paused'] of [
        ['direct',{kind:'session',sessionId:'root'}],
        ['ended',{kind:'session',sessionId:'side'},undefined,'ended'],
        ['once',{kind:'new_once',sessionId:'restore',create:{}}],
        ['shared',{kind:'session',sessionId:'keep'}],
        ['fresh',{kind:'new',create:{}},'side'],
        ['elsewhere',{kind:'new',create:{}},'keep'],
      ]) tasks[id] = {
        record:createAfterScheduleRecord(id,id,3600,Date.now(),id), status, target,
        involvedSessionIds:['root','keep'], ...(pending && {pendingDelivery:{targetSessionId:pending}}),
      }
      await writeFile(path.join(home,'storages','schedule.json'),JSON.stringify({
        unit:{name:'schedule',version:3},global:{},tables:{tasks},
      }))
    }
  } finally { await ctx.fiber.dispose() }
}

export async function checkArchive({home,host,web,browser,button,settings}) {
  const open = async page => {
    await button(page,'Account menu').waitFor({timeout:35000})
    await settings(page)
  }
  await web(browser,async page=>{
    await button(page,'Continue').click({timeout:35000})
    await open(page)
    await button(page,'Archive management').click()
    await page.locator('[data-ov-archive-page] .ou-empty').waitFor()
  })
  await seed(home,host)
  const tasks = async()=>JSON.parse(await readFile(path.join(home,'storages','schedule.json'),'utf8')).tables.tasks
  const usage = page=>page.evaluate(async()=>{
    const r = await fetch('/api/openvulcan/statistics',{method:'POST',headers:{'X-OpenVulcan':'1'},body:JSON.stringify({action:'list'})})
    const {records,failed} = await r.json()
    if (failed) throw Error('Unreadable test session')
    return records.reduce((n,row)=>n+row.total,0)
  })
  await web(browser,async page=>{
    await open(page)
    await button(page,'Archive management').click()
    const observer = await page.context().newPage()
    const removed = []
    observer.on('websocket', socket => socket.on('framereceived', ({payload}) => {
      for (const match of String(payload).matchAll(/"api-session\/removed","args":\["([^"]+)"\]/g))
        removed.push(match[1])
    }))
    await observer.goto(page.url())
    await button(observer,'Account menu').waitFor({timeout:35000})
    const view = page.locator('[data-ov-archive-page]')
    const rows = view.locator('tbody tr')
    await rows.nth(2).waitFor()
    assert.equal(await rows.count(),3)
    await page.screenshot({path:path.join(home,'archive-native.png')})
    // Simulate a locked session without modifying the fixture's stored history.
    // 模拟写锁占用，保留完整的测试会话供后续真实删除。
    const endpoint = '**/api/openvulcan/archives'
    const locked = async route => route.request().postDataJSON().action==='delete'
      ? route.fulfill({json:{completed:[],issue:'locked'}}) : route.continue()
    await page.route(endpoint,locked)
    const native = rows.filter({hasText:'Current notes'})
    await button(native,'Delete permanently').click()
    await button(view.locator('dialog'),'Delete permanently').click()
    const result = view.getByRole('dialog',{name:'Deletion result'})
    await result.getByRole('alert').waitFor()
    assert.match(await result.innerText(),/Deleted.*0/)
    await result.getByText('Current notes',{exact:true}).waitFor()
    await page.screenshot({path:path.join(home,'archive-locked.png')})
    await page.keyboard.press('Escape')
    await result.waitFor({state:'detached'})
    await page.unroute(endpoint,locked)
    assert.equal(await rows.count(),3)
    assert.equal(await view.locator(':scope > [role=alert], :scope > [role=status]').count(),0)
    await view.getByRole('searchbox').fill('Release notes')
    assert.equal(await rows.count(),1)
    await button(rows.first(),'Restore').click()
    await view.locator('[role=status]').filter({hasText:/Restored/}).waitFor()
    await view.getByRole('searchbox').fill('')
    assert.equal(await rows.count(),2)
    // Open the restored session before re-archiving it. The controller now owns
    // a writer, while the other archived sessions are cold.
    // 重新打开再归档，覆盖宿主持有写锁的会话和未加载会话混合删除。
    await button(page,'Back to chat').click()
    const restored = page.getByText(/^(Untitled|Release notes)$/).first()
    await restored.click()
    await page.getByText('Test', {exact:true}).first().waitFor()
    await page.keyboard.press(process.platform==='darwin'?'Meta+Alt+A':'Control+Alt+A')
    await restored.waitFor({state:'hidden'})
    // Drop the archive component's handle cache while the controller keeps
    // the restored session open, as happens during an in-place plugin update.
    // 模拟插件热更新，清空归档组件的句柄缓存，宿主仍持有刚才打开的会话。
    await button(page,'Plugins').click()
    const archive = page.locator('[data-plugin-row$=":openvulcan-archive"]')
    if (!await archive.isVisible()) await page.locator('[data-plugin-scroll-list]').getByText(/OpenVulcan/i).first().click()
    await archive.locator('[role=switch][aria-checked=true]').click()
    await archive.locator('[role=switch][aria-checked=false]').click()
    await archive.locator('[role=switch][aria-checked=true]').waitFor()
    await open(page)
    await button(page,'Archive management').click()
    await rows.nth(2).waitFor()
    await button(page,'General').click()
    await page.locator('.ov-appearance:enabled [data-ov-choice="vulcan-light"]').click()
    await page.locator('html[data-ov-skin=vulcan-light]').waitFor()
    await button(page.locator('[data-ov-settings]'),'Archive management').click()
    await rows.nth(1).waitFor()
    await rows.filter({hasText:'Prototype review'}).getByRole('checkbox').check()
    await rows.filter({hasText:'Release notes'}).getByRole('checkbox').check()
    await button(view.locator('.ou-selection'),'Delete permanently').click()
    const dialog = view.locator('dialog')
    await dialog.waitFor()
    assert.match(await dialog.innerText(),/450 Token/)
    await dialog.locator('[data-archive-schedules="3"]').waitFor()
    await page.screenshot({path:path.join(home,'archive-preview.png')})
    await button(dialog,'Cancel').click()
    assert.equal(await rows.count(),3)
    assert.equal(Object.keys(await tasks()).length,6)
    await button(view.locator('.ou-selection'),'Delete permanently').click()
    await button(dialog,'Delete permanently').click()
    await result.waitFor()
    assert.match(await result.innerText(),/Deleted.*3/)
    assert.equal(await result.getByRole('alert').count(),0)
    await page.screenshot({path:path.join(home,'archive-deleted.png')})
    await button(result,'OK').click()
    await result.waitFor({state:'detached'})
    assert.equal(await view.locator(':scope > [role=status]').count(),0)
    assert.equal(await view.getByText(/Deleted.*3/).count(),0)
    await rows.nth(1).waitFor({state:'detached'})
    assert.equal(await rows.count(),1)
    assert.equal(await usage(page),600)
    for (const id of ['root','side']) assert.equal(removed.filter(key=>key===id).length,1,
      'Expected one removal notification for cold session '+id)
    await observer.close()
    await button(page,'Back to chat').click()
    await button(page,'Account menu').waitFor()
    assert.equal(await page.getByText(/^(Prototype review|Related discussion|Release notes)$/).count(),0)
  })
  await web(browser,async page=>{
    await open(page)
    assert.equal(await usage(page),600)
    const remaining = await tasks()
    assert.deepEqual(Object.keys(remaining).sort(),['elsewhere','fresh','shared'])
    assert.equal(remaining.fresh.pendingDelivery,undefined)
    assert.equal(remaining.elsewhere.pendingDelivery.targetSessionId,'keep')
    assert.equal(remaining.shared.target.sessionId,'keep')
    console.log('Schedule targets, shared participants and fresh delivery reservations verified')
    await button(page.locator('[data-ov-settings]'),'Usage statistics').click()
    const view = page.locator('[data-ov-usage-page]')
    await view.locator('[data-view=manage]').click()
    await view.locator('.ou-management select').selectOption('custom')
    const date = view.locator('.ou-management input[type=date]')
    assert(await button(view,'Preview cleanup').isDisabled())
    const cutoff = await date.getAttribute('max')
    await date.fill(cutoff)
    await button(view,'Preview cleanup').click()
    const dialog = view.locator('dialog')
    await dialog.waitFor()
    assert((await dialog.innerText()).includes(cutoff))
    assert.match(await dialog.innerText(),/600/)
    await button(dialog,'Cancel').click()
    assert.equal(await usage(page),600)
    await view.locator('.ou-management select').selectOption('30')
    await button(view,'Preview cleanup').click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(),/450/)
    await page.screenshot({path:path.join(home,'archive-cleanup.png')})
    await button(dialog,'Permanently delete usage records').click()
    await view.getByText('Usage records cleared.').waitFor()
    assert.equal(await usage(page),150)
  })
  await web(browser,async page=>{
    await open(page)
    assert.equal(await usage(page),150)
    await button(page.locator('[data-ov-settings]'),'Archive management').click()
    const keep = page.locator('[data-ov-archive-page] tbody tr').filter({hasText:'Current notes'})
    await keep.waitFor()
    const {WorkspaceRegistry} = await import(pathToFileURL(path.join(host,'node_modules/@deepseek-ai/dsh-workspace/lib/index.js')).href)
    if ('canDeleteSessions' in WorkspaceRegistry.prototype) {
      await button(keep,'Restore').click()
      await keep.waitFor({state:'detached'})
      await button(page,'Back to chat').click()
      const session = page.getByText(/^(Untitled|Current notes)$/).first()
      await session.click()
      await page.getByText('Test',{exact:true}).first().waitFor()
      await session.click({button:'right'})
      await page.getByText('Delete',{exact:true}).last().click()
      await page.getByText('Delete this session?',{exact:true}).waitFor()
      await button(page,'Delete').last().click()
      await page.getByText('Deleted',{exact:true}).first().waitFor()
      await session.waitFor({state:'hidden'})
      assert.equal(await usage(page),150)
      const until = Date.now()+5000
      while ((await tasks()).shared && Date.now()<until) await new Promise(resolve=>setTimeout(resolve,50))
      const remaining = await tasks()
      assert.deepEqual(Object.keys(remaining).sort(),['elsewhere','fresh'])
      assert.equal(remaining.elsewhere.pendingDelivery,undefined)
      console.log('Native active session deletion and retained usage verified')
    }
  })
  console.log('JSONL archive preview, restore, cascade, retained usage and cutoff across restarts passed.')
}
