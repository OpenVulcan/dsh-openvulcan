import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Seed only the fresh matrix profile, with the actual DSH JSONL writer while
// the Web process is stopped. No inference or user profile is involved.
// 仅在矩阵创建的空白测试目录中，通过真实宿主写入模拟会话。此时 Web 已退出。
async function seed(home, host) {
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
    await writeFile(file,JSON.stringify(state))
  } finally { await ctx.fiber.dispose() }
}

export async function checkArchive({home,host,web,browser,button,modelButton,settings}) {
  const open = async page => {
    await modelButton(page).waitFor({timeout:35000})
    await settings(page)
  }
  await web(browser,async page=>{
    await button(page,'Continue').click({timeout:35000})
    await open(page)
    await button(page,'Archive management').click()
    await page.locator('[data-ov-archive-page] .ou-empty').waitFor()
  })
  await seed(home,host)
  const usage = page=>page.evaluate(async()=>{
    const r = await fetch('/api/openvulcan/statistics',{method:'POST',headers:{'X-OpenVulcan':'1'},body:JSON.stringify({action:'list'})})
    const {records,failed} = await r.json()
    if (failed) throw Error('Unreadable test session')
    return records.reduce((n,row)=>n+row.total,0)
  })
  await web(browser,async page=>{
    await open(page)
    await button(page,'Archive management').click()
    const view = page.locator('[data-ov-archive-page]')
    const rows = view.locator('tbody tr')
    await rows.nth(2).waitFor()
    assert.equal(await rows.count(),3)
    await page.screenshot({path:path.join(home,'archive-native.png')})
    await view.getByRole('searchbox').fill('Release notes')
    assert.equal(await rows.count(),1)
    await button(rows.first(),'Restore').click()
    await view.locator('[role=status]').filter({hasText:/Restored/}).waitFor()
    await view.getByRole('searchbox').fill('')
    assert.equal(await rows.count(),2)
    await button(page,'General').click()
    await page.locator('.ov-appearance:enabled [data-ov-choice="vulcan-light"]').click()
    await page.locator('html[data-ov-skin=vulcan-light]').waitFor()
    await button(page.locator('[data-ov-settings]'),'Archive management').click()
    await rows.nth(1).waitFor()
    await rows.filter({hasText:'Prototype review'}).getByRole('checkbox').check()
    await button(view.locator('.ou-selection'),'Delete permanently').click()
    const dialog = view.locator('dialog')
    await dialog.waitFor()
    assert.match(await dialog.innerText(),/300 Token/)
    await page.screenshot({path:path.join(home,'archive-preview.png')})
    await button(dialog,'Cancel').click()
    assert.equal(await rows.count(),2)
    await button(view.locator('.ou-selection'),'Delete permanently').click()
    await button(dialog,'Delete permanently').click()
    await view.locator('[role=status]').filter({hasText:/Deleted.*2/}).waitFor()
    assert.equal(await rows.count(),1)
    assert.equal(await usage(page),600)
  })
  await web(browser,async page=>{
    await open(page)
    assert.equal(await usage(page),600)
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
    await page.locator('[data-ov-archive-page] tbody tr').filter({hasText:'Current notes'}).waitFor()
  })
  console.log('JSONL archive preview, restore, cascade, retained usage and cutoff across restarts passed.')
}
