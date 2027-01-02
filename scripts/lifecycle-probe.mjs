// Only the installed OpenVulcan modules in this disposable DSH profile are observed.
// 只观测本次隔离配置内实际安装的 OpenVulcan 模块，不改写宿主或安装包。
import { registerHooks } from 'node:module'
import { existsSync, writeFileSync, renameSync } from 'node:fs'
import { join, basename, dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import assert from 'node:assert/strict'
const home = process.env.DSH_HOME
assert(home && basename(dirname(home)).startsWith('dsh-openvulcan-') && process.argv.includes('web'))
const profile = pathToFileURL(join(home,'profiles','web') + '/').href
const fibers = new Map(), calls = {}, closed = {}, report = { calls, closed, samples: [] }
const key = Symbol.for('openvulcan.test.lifecycle')
globalThis[key] = (id, ctx) => {
  calls[id] = (calls[id] ?? 0) + 1
  fibers.set(id, ctx.fiber)
  ctx.effect(() => () => { closed[id] = (closed[id] ?? 0) + 1 })
}
registerHooks({
  load(url, context, next) {
    const key = url.startsWith(profile) && url.match(/\/@openvulcan\/dsh-openvulcan\/lib\/([a-z-]+)\.js(?:\?.*)?$/)?.[1]
    if (!key || url.endsWith('#probe')) return next(url,context)
    const source = JSON.stringify(url + '#probe')
    return { format:'module',shortCircuit:true, source: 'export * from ' + source +
      '; import {apply as start} from ' + source + ';export function apply(ctx, ...args){globalThis[Symbol.for("openvulcan.test.lifecycle")](' +
      JSON.stringify(key) + ',ctx);return start(ctx,...args)}' }
  },
})
function snapshot(i) {
  global.gc()
  const resources = {}
  for (const item of process.getActiveResourcesInfo()) resources[item] = (resources[item] ?? 0)+1
  const effects = Object.fromEntries([...fibers].map(([k,v]) => [k,v.getEffects().length]))
  report.samples.push({ i, resources, effects, heap:process.memoryUsage().heapUsed })
  writeFileSync(join(home, 'progress.json'), JSON.stringify(report))
}
// Gray code changes exactly one dependency per transition. Keep the high cost
// services at the top and observe every possible intersection of the 13 plugins.
const order = ['theme','project-groups','notifications','detection','optimization','archive','git',
  'environment','memory','skills','collaboration','models','usage']
const provides = { models:['openvulcanTaskService','openvulcanBotPortraits'], usage:['openvulcanBotUsage','openvulcanMediaUsage','openvulcanDetectionUsage'],
  skills:['openvulcanAssistantSkills'], git:['openvulcanGit'], collaboration:['openvulcanBotAccess','openvulcanBotActor'] }
async function combinations(root) {
  const context = root.ctx
  const original = new Map([...fibers].map(([name,fiber])=>[name,fiber.inject]))
  const count = 2**order.length
  const observed = new Set()
  const gate = async (name,off) => {
    const fiber = fibers.get(name)
    fiber.setInject(off ? ['openvulcanTestDisabled'] : original.get(name))
    const state = await fiber.settle()
    if (state.reason) throw state.reason
  }
  const rules = (mask, controller) => {
    const on = name => controller && !(mask & (1<<order.indexOf(name)))
    for (const name of order) {
      assert.equal(fibers.get(name).isReady,on(name),name+' ready '+mask)
      assert.equal(calls[name]-(closed[name]??0),Number(on(name)),name+' live '+mask)
    }
    for (const [id,services] of Object.entries(provides)) {
      for (const service of services) assert.equal(!!context.get(service),on(id),service+' '+mask)
    }
    assert.equal(!!context.get('openvulcanToolbox')?.has('env'),on('environment'),'environment '+mask)
    assert.equal(!!context.get('tools').getRegistration('vulcan_tools_call'),on('environment')||on('models'),'tools '+mask)
    assert.equal(!!context.get('openvulcanControl'),controller)
  }
  let last = 0
  for(let n=0;n<count;n++) {
    const mask = n ^ (n>>1)
    if (n) await gate(order[Math.log2(last^mask)],mask & (last^mask))
    rules(mask,true)
    observed.add(mask)
    last = mask
    if (!(n%128)) {
      await sleep(1)
      snapshot('mask-' + n)
    }
  }
  await gate(order[Math.log2(last)],false)
  await gate('index',true)
  for(const fiber of fibers.values()) await fiber.settle()
  rules(0,false)
  await gate('index',false)
  for(const fiber of fibers.values()) await fiber.settle()
  rules(0,true)
  assert.equal(observed.size,count)
  report.combinations = observed.size
}
async function run() {
  while (!existsSync(join(home,'start-probe'))) await sleep(100)
  await sleep(350)
  assert.equal(fibers.size,14,JSON.stringify(calls))
  snapshot(0)
  const root = fibers.get('index')
  const saved = JSON.stringify(root.ctx.get('openvulcanControl'))
  for (let i=1;i<=100;i++) {
    await root.restart()
    for (const fiber of fibers.values()) await fiber.await()
    await sleep(60)
    if (i%10===0 || i<4) snapshot(i)
    assert(JSON.stringify(root.ctx.get('openvulcanControl')) === saved, 'Controller settings changed on reload')
    for (const [name, fiber] of fibers) {
      assert.equal(calls[name],i+1,name)
      assert.equal(closed[name],i,name)
    }
  }
  await sleep(500)
  snapshot('end')
  if (root.setInject) await combinations(root)
  await sleep(500)
  snapshot('restored')
  assert(JSON.stringify(root.ctx.get('openvulcanControl')) === saved, 'Controller settings changed on restore')
  const warm = report.samples.find(sample => sample.i === 10)
  for (const sample of report.samples) {
    if (typeof sample.i === 'number' && sample.i >= 10 || sample.i === 'restored') {
      assert.deepEqual(sample.effects, warm.effects, 'Plugin effects drifted after reload ' + sample.i)
    }
  }
  for (const name of ['index', ...order]) assert.equal(calls[name] - closed[name], 1, name)
}
run().catch(err => { report.error = err.stack }).finally(() => {
  const out = join(home,'probe.json')
  writeFileSync(out+'.tmp',JSON.stringify(report,null,2))
  renameSync(out+'.tmp',out)
})
