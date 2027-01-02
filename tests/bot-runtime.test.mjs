import { test } from 'node:test'
import assert from 'node:assert/strict'
import { promptLibrary } from '../packages/skills/prompts.mjs'
import { permitted, filterTools, inSurface, surfaceRequest, restricted } from '../packages/collaboration/tool-access.ts'
import { emptyRole } from '../packages/collaboration/contracts.ts'
import { role } from '../packages/collaboration/board.ts'

function catalog() {
  let provider
  const host = [
    { name:'system-doc', source:'bundled', provider:'docs', description:'Document', invocation:{modelInvocable:true} },
    { name:'personal', source:'user-dsh', provider:'local', description:'Guide', invocation:{modelInvocable:false} },
    { name:'project', source:'project-agents', provider:'project', description:'Project', invocation:{modelInvocable:true} },
  ]
  const state = { skills: { legacy: {} } }
  const ctx = { get: key => key === 'openvulcanBotGuideIds' ? agent => agent.ids : undefined, skills: { registerProvider: cb => { provider = cb({ invalidate() {} }) },
    list: () => host.concat(provider.list()), get: name => ({ ...host.find(r=>r.name===name), content:'Body' }) } }
  const lib = promptLibrary(ctx, { mutate: cb => cb(state) }, 'tools')
  lib.sync(state)
  const change = async args => { await lib.change(args); lib.sync(state) }
  return { lib, host, provider, state, change }
}

test('SKILL.md is inert data, atomically enabled and removable without touching the runtime catalog', async () => {
  const {lib,provider,change,state} = catalog()
  const markdown = '---\\nname: report\\ndescription: Read evidence\\ntools: [bash]\\n---\\nReview first.'.replaceAll('\\n','\n')
  await change({action:'installPrompt',markdown})
  const candidate = provider.list().find(row=>row.name==='report')
  assert.equal((await provider.get(candidate)).content, 'Review first.')
  assert.equal(candidate.tools,undefined)
  const opts = {scope:{session:{}, ids:[]}}
  assert(!provider.list(opts).some(row=>row.name==='report'))
  assert.equal(await provider.get(candidate,opts),undefined)
  opts.scope.ids.push('prompt:report')
  assert.equal((await provider.get(candidate,opts)).content,'Review first.')
  await assert.rejects(change({action:'installPrompt',markdown}))
  await assert.rejects(change({action:'installPrompt',markdown:markdown.replace('report','openvulcan-manual')}))
  await assert.rejects(change({action:'uninstall',id:'prompt:openvulcan-manual'}))
  const id = 'prompt:report'
  await change({action:'enabled',id,enabled:false})
  assert.equal(await provider.get(candidate),undefined)
  assert(!lib.guides().some(row=>row.id===id))
  await change({action:'enabled',id,enabled:true})
  assert.equal(lib.body(id,candidate.locator),'Review first.')
  await change({action:'uninstall',id})
  assert.equal(lib.body(id,candidate.locator),undefined)
  assert.deepEqual(state.skills,{legacy:{}})
})

test('DSH source and invocation policies stay separate from an explicit instruction copy',async()=>{
  const {lib,provider,change,host} = catalog()
  const rows = await lib.catalog()
  assert(!rows.some(r=>r.name==='project'))
  const system = rows.find(r=>r.prompt.origin==='system')
  const user = rows.find(r=>r.prompt.origin==='user')
  await assert.rejects(change({action:'enabled',id:user.id,enabled:true}))
  await change({action:'enabled',id:system.id,enabled:true})
  assert(!provider.list().some(r=>r.name===system.name))
  const saved = lib.guides().find(r=>r.id===system.id)
  assert.equal(lib.body(saved.id,saved.version),'Body')
  host.shift()
  assert((await lib.catalog()).find(r=>r.id===system.id).prompt.detached)
  await change({action:'enabled',id:system.id,enabled:false})
  assert(!lib.guides().some(r=>r.id===system.id))
})

test('surface grants narrow live tools independently, retaining explicit role restrictions', () => {
  const r = role({...emptyRole, name:'agent', blocked:['desktopControl','localAgent']})
  const all = ['mcp__codex__codex', 'mcp__playwright__browser_click', 'cua_run_code', 'web_search', 'pwsh']
  assert(restricted(r))
  assert.deepEqual(filterTools(r, all, []), [all[1], 'web_search','pwsh'])
  assert(!permitted({...r, tools:all}, 'cua_run_code'))
  assert(!permitted({...r, tools:['web_search']}, all[1]))
  assert.throws(() => role({...emptyRole, name:'agent',blocked:['unsupported']}))
  assert(inSurface(all[0], surfaceRequest('/cli codex inspect')))
  assert(!inSurface('mcp__opencode__call', surfaceRequest('/cli codex inspect')))
  assert(!inSurface('bash', surfaceRequest('/cli cli-custom inspect')))
  assert(inSurface(all[1], surfaceRequest('/browser open')))
  assert(inSurface('cua', surfaceRequest('/computer inspect')))
  assert.throws(() => surfaceRequest('/cli ./untrusted inspect'))
  assert.throws(() => surfaceRequest('/cli cli-foo__bar inspect'))
  assert.equal(surfaceRequest('document /cli codex only'), undefined)
})
