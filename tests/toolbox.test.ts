import { strict as assert } from 'node:assert'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { SettingsNamespace } from '@deepseek-ai/dsh-settings/types'
import { SkillRegistry } from '@deepseek-ai/dsh-skill'
import { ToolsService, type ToolExecution, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { ApprovalService, type ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { installToolbox, type Extension } from '../packages/toolbox/index.ts'

const name = 'vulcan_tools_call'
const params = { nested: [{ input: ['a', 'b'] }], quality: 2 }
const run = { name: 'image_gen', type: 'run', params }
const help = { ...run, type: 'help' }

async function harness(t: TestContext, policy: 'ask' | 'never' = 'ask') {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  const state = { available: true, active: false, pending: false, runs: 0, asks: 0,
    answer: async (): Promise<ApprovalOutcome> => 'allowed-once' }
  const full = policy === 'never'
  const permission = { preset: full ? 'danger-full-access' : 'workspace-write',
    sandbox: full ? 'danger-full-access' : 'workspace-write', approval: policy }
  ctx.provide('permissionPresets', { current: () => permission.preset, resolve: () => permission })
  ctx.provide('sandboxPolicy', { resolve: () => ({ mode: permission.sandbox }) })
  const events: { type: string; data: unknown }[] = []
  const offsets: number[] = []
  const session = {
    get seq() { return events.length },
    append(type: string, data: unknown) { events.push({ type, data }) },
    async readEvents(start: number) { offsets.push(start); return events.slice(start) },
  }
  const agent = { session } as unknown as NonNullable<ToolExecution['agent']>
  ctx.provide('systemPrompt', { tools() {}, context() {}, getContextOrder: () => 1 })
  ctx.provide('sessionProjections', { register: async () => ({ stateOf: () => ({ turnOpen: true }) }) })
  ctx.provide('planMode', { get: () => ({ active: state.active, pending: state.pending }) })
  await ctx.plugin(ToolsService)
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(ApprovalService, { policy })
  ctx.tools.setRoot(new NativeToolRegistry())
  ctx.on('approval/request', async () => { state.asks++; return state.answer() })
  const extension: Extension & { skill: NonNullable<Extension['skill']> } = {
    name: run.name, skill: { name: 'demo-image', description: 'Synthetic image tool', content: 'Call the demo.' },
    available: async () => state.available, help: async data => ({ help: data }),
    run: async data => { state.runs++; return data },
  }
  const { register, invalidate, catalog } = installToolbox(ctx)
  const primary = ctx.inject(['tools'], scope => register(scope, [extension]))
  await ctx.fiber.await()
  let seq = 0
  async function execute(args: unknown, callId = 'call-' + seq++) {
    const batch = await ctx.tools.execute({
      agent, signal: new AbortController().signal,
      calls: [{ type: 'tool-call', name, id: callId as ToolExecution['callId'], arguments: JSON.stringify(args) }],
    })
    const result = batch.results.find(item => item.callId === callId)?.result
    assert(result)
    return result
  }
  return { ctx, agent, catalog, state, events, offsets, execute, invalidate, extension, permission, primary, register }
}

test('skill discovery discards withdrawn tools while a provider is still loading', async t => {
  const { primary, extension, catalog } = await harness(t)
  let finish!: (ok: boolean) => void
  const available = new Promise<boolean>(resolve => { finish = resolve })
  extension.available = () => available
  const loading = catalog()
  await primary.dispose()
  finish(true)
  assert.deepEqual(await loading, [])
})

test('one generic tool, strict root, nested parameters, read-only help and approval per run', async t => {
  const { ctx, state, events, offsets, execute } = await harness(t)
  assert.deepEqual(ctx.tools.getAll().map(item => item.name), [name])
  for (const args of [null, { ...run, extra: 1 }, { ...run, params: [] }, { ...run, type: 'other' },
    { ...run, name: 'missing' }, { name: run.name, type: 'run' }]) {
    assert.equal((await execute(args)).isError, true)
  }
  assert.deepEqual((await execute(help)).value, { help: params })
  assert.equal(state.asks, 0)
  assert.deepEqual((await execute(run, 'once')).value, params)
  assert.equal((await execute(run, 'once')).isError, true)
  assert.deepEqual((await execute(run)).value, params)
  assert.equal(state.runs, 2)
  assert.equal(state.asks, 2)
  assert.deepEqual(offsets, [0, 2])
  assert.equal(events.length, 4)
})

test('independent features share one dispatcher, withdraw skills on disable and can restart', async t => {
  const { ctx, primary, register, extension, execute } = await harness(t)
  const secondary = { ...extension, name: 'env', skill: { ...extension.skill, name: 'demo-environment' } }
  const enable = () => ctx.inject(['tools'], scope => register(scope, [secondary]))
  const other = enable()
  await ctx.fiber.await()
  assert.deepEqual(ctx.tools.getAll().map(tool => tool.name), [name])
  assert(await ctx.skills.get(secondary.skill.name))
  await primary.dispose()
  assert.equal(await ctx.skills.get(extension.skill.name), undefined)
  assert.equal((await execute(help)).isError, true)
  assert.equal((await execute({ ...help, name: secondary.name })).isError, false)
  await other.dispose()
  await ctx.fiber.await()
  assert.equal(await ctx.skills.get(secondary.skill.name), undefined)
  assert.equal(ctx.tools.getAll().length, 0)
  const again = enable()
  await again.await()
  await ctx.fiber.await()
  assert(await ctx.skills.get(secondary.skill.name))
  assert.deepEqual(ctx.tools.getAll().map(tool => tool.name), [name])
  await again.dispose()
})

test('Full access runs directly with prompts disabled, once per distinct tool call', async t => {
  const { execute, state, events, offsets } = await harness(t, 'never')
  assert.equal((await execute(help)).isError, false)
  assert.deepEqual((await execute(run, 'first')).value, params)
  assert.equal((await execute(run, 'first')).isError, true)
  assert.deepEqual((await execute(run, 'second')).value, params)
  assert.equal(state.runs, 2)
  assert.equal(state.asks, 0)
  assert.deepEqual(events, [])
  assert.deepEqual(offsets, [])
})

test('no prompts alone, Auto review and parent sandbox restrictions do not mean Full access', async t => {
  const { execute, state, permission } = await harness(t, 'never')
  for (const preset of ['auto', 'custom', 'workspace-write']) {
    permission.preset = preset
    assert.equal((await execute(run)).isError, true)
  }
  permission.preset = 'danger-full-access'
  permission.sandbox = 'workspace-write'
  assert.equal((await execute(run)).isError, true)
  permission.sandbox = 'danger-full-access'
  permission.approval = 'ask'
  assert.equal((await execute(run)).isError, true)
  assert.equal(state.runs, 0)
})

test('Full access preserves independent tool decisions and plan mode', async t => {
  const { ctx, execute, state } = await harness(t, 'never')
  for (const decision of [{ kind: 'deny', reason: 'blocked' }, { kind: 'cancel' }, { kind: 'ask' }] as const) {
    const off = ctx.on('tools/pre-execute', async () => decision)
    assert.equal((await execute(run)).isError, true)
    off()
  }
  state.active = true
  assert.equal((await execute(run)).isError, true)
  assert.equal(state.runs, 0)
})

test('Full access is rechecked after preparing media and before paid dispatch', async t => {
  const { execute, state, permission, extension } = await harness(t, 'never')
  extension.run = async (_params, _exec, checkApproval) => {
    permission.preset = 'workspace-write'
    checkApproval()
    state.runs++
    return {}
  }
  assert.equal((await execute(run)).isError, true)
  assert.equal(state.runs, 0)
})

test('skill discovery, loading and execution follow live availability and invalidation', async t => {
  const { ctx, state, extension, execute, invalidate } = await harness(t)
  const skill = extension.skill
  state.available = false
  assert.deepEqual(await ctx.skills.list(), [])
  assert.equal((await execute(run)).isError, true)
  assert.equal((await execute(help)).isError, true)
  state.available = true
  ctx.emit('settings/document-updated', 'demo' as SettingsNamespace, 1)
  assert.equal((await ctx.skills.get(skill.name))?.content, skill.content)
  state.available = false
  assert.equal(await ctx.skills.get(skill.name), undefined)
  state.available = true
  invalidate()
  assert((await ctx.skills.list()).some(item => item.name === skill.name && item.invocation.modelInvocable))
  state.available = false
  ctx.emit('credentials/reference-updated', 'demo' as Parameters<Context['credentials']['resolve']>[0])
  assert.deepEqual(await ctx.skills.list(), [])
  assert.equal(state.asks, 0)
})

test('extension validation precedes approval and the preview is present on the one request', async t => {
  const { ctx, state, execute, extension } = await harness(t)
  const summary = 'demo-input.png to demo-output.png'
  extension.preview = args => {
    if (!args.nested) throw new Error('Invalid input')
    return summary
  }
  assert.equal((await execute({ ...run, params: {} })).isError, true)
  assert.equal(state.asks, 0)
  let preview = ''
  ctx.on('approval/request', (req, next) => {
    preview = req.displayReason?.en ?? ''
    return next()
  }, { prepend: true })
  assert.equal((await execute(run)).isError, false)
  assert(preview.includes(summary))
  assert.equal(state.asks, 1)
})

test('downstream denials, cancellation and additional approval requirements survive', async t => {
  const { ctx, state, execute } = await harness(t)
  const deny = ctx.on('tools/pre-execute', async () => ({ kind: 'deny', reason: 'blocked' }))
  assert.equal((await execute(run)).isError, true)
  deny()
  const cancel = ctx.on('tools/pre-execute', async () => ({ kind: 'cancel' }))
  assert.equal((await execute(run)).isError, true)
  cancel()
  assert.equal(state.asks, 0)
  ctx.on('tools/pre-execute', async () => ({ kind: 'ask', reason: 'other requirement' }))
  for (const answer of ['cancelled', 'rejected', 'unavailable'] as const) {
    state.answer = async () => answer
    assert.equal((await execute(run)).isError, true)
  }
  assert.equal(state.asks, 3)
  assert.equal(state.runs, 0)
})

test('a suppressed ask or an approval for help cannot authorize a run', async t => {
  const { ctx, state, execute } = await harness(t)
  ctx.on('tools/pre-execute', async () => ({ kind: 'ask' }))
  assert.equal((await execute(help, 'shared')).isError, false)
  ctx.on('tools/pre-execute', async (_exec, next) => { await next(); return { kind: 'allow' } }, { prepend: true })
  assert.equal((await execute(run, 'shared')).isError, true)
  const definition = ctx.tools.get(name)
  assert(definition)
  await assert.rejects(definition.execute(run, { arguments: run, signal: new AbortController().signal } as ToolRunContext))
  assert.equal(state.asks, 1)
  assert.equal(state.runs, 0)
})

test('an execution wrapper cannot retry a paid operation with the same approval', async t => {
  const { ctx, state, execute, extension } = await harness(t)
  extension.run = async () => { state.runs++; throw new Error('Uncertain result') }
  ctx.on('tools/execute', async (_exec, next) => {
    const first = await next()
    return first.isError ? next() : first
  })
  assert.equal((await execute(run)).isError, true)
  assert.equal(state.asks, 1)
  assert.equal(state.runs, 1)
})

test('a credential or catalog revision while preparing files invalidates the paid dispatch', async t => {
  const { state, execute, invalidate, extension } = await harness(t)
  extension.run = async (_params, _exec, checkApproval) => {
    invalidate()
    checkApproval()
    state.runs++
    return {}
  }
  assert.equal((await execute(run)).isError, true)
  assert.equal(state.asks, 1)
  assert.equal(state.runs, 0)
})

test('plan mode and changes during approval prevent dispatch', async t => {
  const { state, execute, invalidate } = await harness(t)
  state.active = true
  assert.equal((await execute(run)).isError, true)
  state.active = false
  state.pending = true
  assert.equal((await execute(run)).isError, true)
  state.pending = false
  state.answer = async () => { invalidate(); return 'allowed-once' }
  assert.equal((await execute(run)).isError, true)
  state.answer = async () => { state.active = true; return 'allowed-once' }
  assert.equal((await execute(run)).isError, true)
  assert.equal(state.asks, 2)
  assert.equal(state.runs, 0)
})

test('Bot scope filters extension guides, help, approval and run without changing ordinary sessions', async t => {
  const { ctx, agent, state, extension, execute, catalog, invalidate } = await harness(t)
  let enabled = false
  ctx.provide('openvulcanBotAccess', { allows: (scope, id) => scope !== agent || (enabled && id === run.name) })
  assert.deepEqual((await catalog()).map(r=>r.id), [run.name])
  assert.deepEqual(await ctx.skills.list({scope:agent}), [])
  assert(await ctx.skills.get(extension.skill.name))
  assert.equal((await execute(help)).isError,true)
  assert.equal((await execute(run)).isError,true)
  assert.equal(state.asks,0)
  enabled = true
  invalidate()
  assert(await ctx.skills.get(extension.skill.name,{scope:agent}))
  assert.deepEqual((await execute(run)).value,params)
  assert.equal(state.runs,1)
  state.available = false
  assert.deepEqual(await catalog(),[])
  assert.equal((await execute(run)).isError,true)
  assert.equal(state.runs,1)
})
