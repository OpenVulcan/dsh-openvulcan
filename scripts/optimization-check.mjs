import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { appendFile, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises'
import { zstdCompressSync } from 'node:zlib'
import path from 'node:path'
import { seed } from './archive-check.mjs'
import { checkHistory } from './history-check.mjs'

async function digests(home) {
  const dir = path.join(home,'sessions')
  const files = (await readdir(dir,{recursive:true})).filter(f=>f.endsWith('.jsonl.zstd') && ['root','keep','side','restore'].includes(path.basename(path.dirname(f)))).sort()
  assert.equal(files.length,5)
  const output = {}
  for (const file of files) {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(path.join(dir,file))) hash.update(chunk)
    output[file] = hash.digest('hex')
  }
  return output
}

export async function checkOptimization({home,host,web,browser,button,settings}) {
  const open = async page => {
    await button(page,'Account menu').waitFor({timeout:35000})
    await settings(page)
    await button(page,'Session optimization').click()
    return page.locator('[data-ov-optimization-page]')
  }
  await web(browser,async page=>{
    await button(page,'Continue').click({timeout:35000})
    const view = await open(page)
    await view.locator('.osa-start').waitFor()
  })
  await seed(home,host,{emptySessions:true})
  // A historical artifact survives a DSH upgrade. Only the current generation
  // supplies the event breakdown, while both contribute to disk use.
  // 隔离样本保留历史版本，磁盘占用包含两份，分析只使用当前版本。
  const sessions = path.join(home,'sessions')
  const current = (await readdir(sessions,{recursive:true})).find(file=>
    path.basename(path.dirname(file))==='root' && /^session\.v\d+\.jsonl\.zstd$/.test(path.basename(file)))
  assert.ok(current)
  const version = Number(path.basename(current).split('.')[1].slice(1))-1
  assert.ok(version>0)
  const older = zstdCompressSync(JSON.stringify({type:'session',version,id:'root',createdAt:1,isSeeded:false,delegationDepth:0})+'\n')
  await writeFile(path.join(sessions,path.dirname(current),'session.v'+version+'.jsonl.zstd'),older,{flag:'wx'})
  const currentBytes = (await stat(path.join(sessions,current))).size
  const before = await digests(home)
  await web(browser,async page=>{
    const actions = []
    page.on('request',req=>{
      if (req.url().endsWith('/api/openvulcan/session-optimization')) actions.push(req.postDataJSON().action)
    })
    const view = await open(page)
    const rows = view.locator('article')
    await rows.nth(3).waitFor()
    const total = await view.locator('article .osa-analyze:enabled').count()
    assert.ok(total>=4)
    assert.ok(actions.length && actions.every(action=>action==='list'))
    const clean = view.locator('.osa-cleanup')
    const dialog = view.getByRole('dialog')
    await page.evaluate(()=>localStorage.setItem('dsh.conversation.blank-draft',JSON.stringify({draft:'unsent'})))
    await view.getByRole('button',{name:/Refresh/}).click()
    await view.locator('.osa-cleanup:enabled').waitFor()
    await view.locator('select').first().selectOption('emptyOnly')
    await view.getByRole('searchbox').fill('blank-project')
    assert.equal(await rows.count(),1)
    assert.equal(await rows.locator('.osa-empty').count(),1)
    assert.equal(await rows.locator('.osa-remove').count(),0)
    await clean.click()
    assert.equal(await dialog.locator('li').count(),1)
    await dialog.locator('footer button').first().click()
    assert.ok(actions.every(action=>action==='list'))
    await view.getByRole('searchbox').fill('blank-')
    assert.equal(await rows.count(),4)
    assert.equal(await view.locator('[data-session-id=blank-draft] .osa-empty').count(),1)
    assert.equal(await view.locator('[data-session-id=blank-draft] .osa-remove').count(),0)
    await view.locator('select').first().selectOption('detachedOnly')
    assert.equal(await rows.count(),1)
    const detached = view.locator('[data-session-id=blank-ungrouped]')
    assert.equal(await detached.locator('.osa-detached').count(),1)
    assert.ok(!(await detached.locator('.osa-session strong').innerText()).includes('blank-ungrouped'))
    await detached.locator('.osa-remove').click()
    assert.equal(await dialog.locator('li').count(),1)
    await dialog.locator('footer button').first().click()
    assert.ok(actions.every(action=>action==='list'))
    await view.locator('select').first().selectOption('emptyOnly')
    await page.screenshot({path:path.join(home,'optimization-blanks.png')})
    await detached.locator('.osa-remove').click()
    assert.equal(await dialog.locator('li').count(),1)
    await dialog.locator('.ou-danger').click()
    await dialog.locator('footer .ou-primary').waitFor()
    assert.equal(await dialog.locator('[data-removed]').getAttribute('data-removed'),'1')
    await dialog.locator('footer .ou-primary').click()
    assert.equal(await detached.count(),0)
    assert.equal(await rows.count(),3)
    await clean.click()
    assert.equal(await dialog.locator('li').count(),2)
    await page.screenshot({path:path.join(home,'optimization-cleanup.png')})
    // Simulate an edit from another window while confirmation is open.
    // 确认期间另一窗口追加了内容，原清单不能授权删除这个会话。
    const changed = path.join(sessions,path.dirname(path.dirname(current)),'blank-changed',path.basename(current))
    await appendFile(changed,zstdCompressSync(JSON.stringify({type:'session/title',time:Date.now(),seq:1,
      data:{title:'Keep this session',messageSeqs:[],source:{kind:'user'}}})+'\n'))
    await dialog.locator('.ou-danger').click()
    await dialog.locator('footer .ou-primary').waitFor()
    assert.equal(await dialog.locator('[data-removed]').getAttribute('data-removed'),'1')
    assert.equal(await dialog.locator('[data-skipped]').getAttribute('data-skipped'),'1')
    await dialog.locator('footer .ou-primary').click()
    assert.equal(await rows.count(),1)
    assert.equal(await rows.first().getAttribute('data-session-id'),'blank-draft')
    assert.ok(await clean.isDisabled())
    await view.locator('select').first().selectOption('any')
    assert.equal(await rows.count(),2)
    for (const id of ['blank-changed','blank-draft']) assert.equal(await view.locator('[data-session-id='+id+']').count(),1)
    const workspace = JSON.parse(await readFile(path.join(home,'storages','workspace.json'),'utf8'))
    const project = workspace.tables.workspaces[workspace.global.defaultWorkspaceId]
    assert.ok(project.sessionIds.includes('blank-changed') && !project.sessionIds.includes('blank-project'))
    const files = await readdir(sessions,{recursive:true})
    for (const id of ['blank-project','blank-ungrouped']) assert.ok(!files.some(f=>path.basename(f)===id))
    await view.getByRole('searchbox').fill('')
    const lifecycle = await page.evaluate(async()=>{
      const request = async (action,key) => {
        const res = await fetch('/api/openvulcan/session-optimization',{
          method:'POST',headers:{'X-OpenVulcan':'1'},body:JSON.stringify({action,key}),
        })
        return res.json()
      }
      const {rows} = await request('list')
      const {key} = rows.find(r=>r.id==='root')
      const {ticket} = await request('start',key)
      const second = await request('start',key)
      await request('cancel',ticket)
      return [second.issue,(await request('poll',ticket)).issue]
    })
    assert.deepEqual(lifecycle,['busy','cancelled'])
    actions.length = 0
    const root = view.locator('[data-session-id=root]')
    assert.equal(await root.locator('.osa-size b').getAttribute('title'),(currentBytes+older.length)+' B')
    assert.equal(await root.locator('.osa-size small').count(),2)
    assert.ok((await view.locator('.osa-summary').innerText()).includes(older.length+' B'))
    await root.locator('.osa-analyze').click()
    await root.locator('.osa-toggle').click()
    assert.equal(await root.locator('[data-category]').count(),12)
    assert.ok(await root.locator('[data-category=assistant] [title]').evaluate(el=>parseInt(el.title)>0))
    assert.ok((await root.innerText()).includes('Prototype review'))
    await view.locator('select').first().selectOption('archived')
    assert.equal(await rows.count(),3)
    // Change only the isolated fixture timestamp between inventory and scan.
    // 只更改隔离样本时间，模拟清单加载后的一条过期记录。
    const sample = path.join(home,'sessions',Object.keys(before).find(f=>path.basename(path.dirname(f))==='keep'))
    const original = await stat(sample)
    await utimes(sample,original.atime,new Date(original.mtimeMs+5000))
    await view.locator('.osa-start').click()
    await view.locator('[data-session-id=restore] .osa-bar').waitFor()
    const retry = view.locator('.osa-retry:enabled')
    await retry.waitFor()
    assert.equal(await view.locator('.osa-bar').count(),2)
    assert.equal(actions.filter(a=>a==='start').length,2)
    await retry.click()
    await view.locator('[data-session-id=keep] .osa-bar').waitFor()
    assert.equal(await view.locator('.osa-retry').count(),0)
    assert.equal(actions.filter(a=>a==='start').length,3)
    assert.equal(await view.locator('.osa-bar').count(),3)
    await view.locator('select').first().selectOption('any')
    const side = view.locator('[data-session-id=side]')
    await view.locator('.osa-start').click()
    await side.locator('.osa-bar').waitFor()
    await view.getByRole('searchbox').fill('Related discussion')
    assert.equal(await rows.count(),1)
    await view.getByRole('searchbox').fill('')
    await view.getByRole('button',{name:/Refresh/}).click()
    await view.locator('.osa-start').waitFor()
    await view.locator('article .osa-analyze:enabled').first().waitFor()
    await root.locator('.osa-toggle').click()
    for (const id of ['root','keep','restore','side']) assert.equal(await view.locator('[data-session-id='+id+'] .osa-bar').count(),1)
    // Inject two failures without changing either file. Only the archived
    // one should be retried, keeping the hidden failure on the same revision.
    // 模拟两个版本未变化的失败项。重试已归档项后，隐藏的失败项必须保留。
    const endpoint = '**/api/openvulcan/session-optimization'
    const failScan = async route=>{
      const response = await route.fetch()
      const json = await response.json()
      if (route.request().postDataJSON().action==='poll') {
        for (const update of json.updates ?? []) update.outcome = {issue:'invalid'}
      }
      await route.fulfill({response,json})
    }
    await page.route(endpoint,failScan)
    const keep = view.locator('[data-session-id=keep]')
    for (const row of [side,keep]) {
      await row.locator('.osa-analyze:enabled').click()
      await row.locator('.osa-analyze:enabled').waitFor()
      await row.locator('.osa-bar').waitFor({state:'detached'})
    }
    await page.unroute(endpoint,failScan)
    const sideError = await side.locator(':scope > small').innerText()
    await view.locator('select').first().selectOption('archived')
    await retry.click()
    await keep.locator('.osa-bar').waitFor()
    await view.locator('select').first().selectOption('current')
    assert.equal(await side.locator(':scope > small').innerText(),sideError)
    await retry.click()
    await side.locator('.osa-bar').waitFor()
    await view.locator('select').first().selectOption('any')
    for (const skin of ['native','vulcan-light','vulcan-dark']) {
      if (skin!=='native') {
        await button(page,'General').click()
        await page.locator('[data-ov-choice="'+skin+'"]').click()
        await page.locator('html[data-ov-skin="'+skin+'"]').waitFor()
        await button(page,'Session optimization').click()
        await view.locator('select').first().selectOption('archived')
        await view.locator('.osa-start:enabled').click()
        await view.locator('.osa-start:disabled').waitFor()
        await root.locator('.osa-toggle').click()
      }
      await page.screenshot({path:path.join(home,'optimization-'+skin+'.png')})
      await page.setViewportSize({width:900,height:780})
      assert.ok(await view.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
      await page.setViewportSize({width:1260,height:800})
    }
  })
  assert.deepEqual(await digests(home),before)
  await checkHistory({home,host,web,browser,open})
}
