import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { limits } from '../packages/environment/contracts.ts'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { Extension } from '../packages/toolbox/index.ts'
import { installEnvironment, processValues, shellValues } from '../packages/environment/host.ts'
import { Prompts } from '../packages/environment/prompts.ts'
import { change, effective, EnvironmentStore, metadata, setSession, storeKey, variableName, type Row } from '../packages/environment/store.ts'

const at = { session: 's1', workspace: 'w1' }
const home = mkdtempSync(join(tmpdir(), 'ov-env-test-'))
const priorHome = process.env.DSH_HOME
process.env.DSH_HOME = home
after(() => {
  if (priorHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = priorHome
  rmSync(home, { recursive: true, force: true })
})
const global = { scope: 'global', target: '' } as const
const workspace = { scope: 'workspace', target: at.workspace } as const
const session = { scope: 'session', target: at.session } as const
const token = { name: 'TOKEN', secret: true, value: 'fixture-38' }

function fixture() {
  let record: CredentialRecord | undefined
  let reject = false
  const refs = new Map<string, string>()
  const snapshots: Row[][] = []
  const storage: ConstructorParameters<typeof EnvironmentStore>[0] = {
    async readRecord(key) {
      assert.equal(key, storeKey)
      return record
    },
    async modifyRecord(key, edit) {
      assert.equal(key, storeKey)
      const next = await edit(record)
      if (reject) throw new Error('fixture failure')
      if (next) record = next
      return record
    },
    async set(ref, value) { refs.set(ref, value) },
    async resolve(ref) { return refs.has(ref) ? { source: 'file', value: refs.get(ref)! } : undefined },
    async unset(ref) { refs.delete(ref) },
  }
  const store = new EnvironmentStore(storage, rows => snapshots.push(rows))
  return { store, storage, refs, snapshots, fail: () => { reject = true },
    snapshot: () => structuredClone({ record, refs }),
    restore(saved: { record?: CredentialRecord; refs: Map<string,string> }) {
      record = saved.record
      refs.clear()
      for (const [key, value] of saved.refs) refs.set(key, value)
    },
    corrupt: () => { record = { kind: 'grant', payload: { version: 2, rows: [] } } } }
}

test('scope precedence is case-insensitive and a secret masks public aliases', () => {
  const rows: Row[] = []
  change(rows, global, { name: 'Region', value: 'global', secret: false }, 'create')
  change(rows, workspace, { name: 'REGION', value: 'local', secret: false }, 'create')
  change(rows, session, { ...token, name: 'region' }, 'create')
  assert.deepEqual(shellValues(rows, at), {})
  assert.deepEqual(shellValues(rows, { ...at, session: 's2' }), { DSH_OV_REGION: 'local' })
  assert.deepEqual(shellValues(rows, { session: 's3', workspace: 'w2' }), { DSH_OV_REGION: 'global' })
  assert.deepEqual(effective(rows, at).map(metadata), [{ ...session, name: 'region', description: '', secret: true }])
  assert.throws(() => setSession(rows, at, { name: 'REGION', value: 'replace' }))
  assert.throws(() => setSession(rows, at, { name: 'region' }))
  change(rows, session, { name: 'region' }, 'delete')
  setSession(rows, at, { name: 'REGION', value: 'this session' })
  assert.deepEqual(shellValues(rows, at), { DSH_OV_REGION: 'this session' })
  setSession(rows, at, { name: 'region' })
  assert.deepEqual(shellValues(rows, at), { DSH_OV_REGION: 'local' })
  change(rows, global, token, 'create')
  assert.throws(() => setSession(rows, at, { name: 'Token', value: 'hidden' }))
})

test('malformed names, host aliases, NULs and non-global MCP publication are rejected', () => {
  for (const name of ['A-1', '0Z', 'DSH_HOME', 'dSh_Profile', 'DSH_PROFILE_DIR', 'DSH_PTY_SESSION_ID', 'DSH_NODE_EXECUTABLE', 'DSH_INSTALL_DIR', 'dsh_web_url', 'DSH_', '__proto__', 'constructor', 'a'.repeat(limits.name + 1)]) {
    assert.throws(() => variableName(name))
  }
  for (const value of ['', 'a\0b', 'z'.repeat(limits.value + 1)]) {
    assert.throws(() => change([], global, { ...token, value }, 'create'))
  }
  for (const target of [workspace, session]) {
    assert.throws(() => change([], target, { ...token, publish: true }, 'create'))
  }
})

test('editable DSH prefix keeps custom spellings and rejects reserved names at the write boundary', () => {
  const rows: Row[] = []
  const name = 'DSH_MyService'
  change(rows, global, { ...token, name, inject: true }, 'create')
  assert.deepEqual(processValues(rows, at), { [name]: token.value })
  assert.deepEqual(shellValues(rows, at), {})
  assert.throws(() => change(rows, global, { ...token, name: 'Dsh_Home', inject: true }, 'create'))
  assert.throws(() => setSession(rows, at, { name: 'DSH_SHELL', value: 'example' }))
  assert.equal(rows.length, 1)
})

test('original names require a separate user choice on the effective row and retain case', async () => {
  const { store } = fixture()
  const value = { ...token, name: 'Service_Token' }
  const first = await store.update('', rows => change(rows, global, value, 'create'))
  assert.deepEqual(processValues(first.rows, at), {})
  assert.throws(() => change([], global, { ...value, inject: 'yes' }, 'create'))
  await store.update(first.revision, rows => change(rows, global, { ...value, value: undefined, inject: true }, 'save'))
  const saved = (await store.read()).rows
  assert.deepEqual(processValues(saved, at), { Service_Token: value.value })
  assert.deepEqual(shellValues(saved, at), {})
  assert(!('value' in metadata(saved[0]!)))
  const lower = { ...value, name: 'service_token', value: 'workspace' }
  await store.update(undefined, rows => change(rows, workspace, lower, 'create'))
  assert.deepEqual(processValues(store.rows, at), {})
  assert.deepEqual(processValues(store.rows, { session: 'other' }), { Service_Token: value.value })
  await store.update(undefined, rows => change(rows, session, { ...lower, value: 'session', inject: true }, 'create'))
  assert.deepEqual(processValues(store.rows, at), { service_token: 'session' })
  await store.update(undefined, rows => change(rows, session, { ...lower, inject: false, value: undefined }, 'save'))
  assert.deepEqual(processValues((await store.read()).rows, at), {})
  assert.equal(effective(store.rows, at)[0]?.value, 'session')
})

test('interrupted reference updates recover the last committed grant without copying new values', async () => {
  for (const action of ['create','rotate','revoke','delete']) {
    const f = fixture()
    const first = { ...token, publish: true }
    if (action !== 'create') await f.store.update('', rows => change(rows, global, first, 'create'))
    f.refs.set('UNRELATED', 'keep')
    const before = f.snapshot()
    const cuts: ReturnType<typeof f.snapshot>[] = []
    for (const method of ['set','unset'] as const) {
      const save = f.storage[method].bind(f.storage)
      f.storage[method] = async (key, value?: string) => {
        await save(key, value!)
        cuts.push(f.snapshot())
      }
    }
    await f.store.update(undefined, rows => change(rows, global,
      { ...first, value: 'replacement', publish: action !== 'revoke' },
      action === 'delete' || action === 'create' ? action : 'save'))
    assert.equal(cuts.length, 1)
    const saved = cuts[0]!
    assert(!JSON.stringify(saved.record).includes('replacement'))
    f.restore(saved)
    const restart = new EnvironmentStore(f.storage, () => {})
    const restored = await restart.read()
    assert.equal(restored.rows.length, action === 'create' ? 0 : 1)
    assert.deepEqual(f.refs, before.refs)
    assert(!JSON.stringify(f.snapshot().record).includes('pending'))
    if (restored.rows.length) {
      f.refs.set(restored.rows[0]!.mcp!, 'old-drift')
      await restart.read()
      assert.deepEqual(f.refs, before.refs)
    }
  }
})

test('a failed final record commit rolls back the already written MCP reference', async () => {
  const f = fixture()
  const published = { ...token, publish: true }
  const first = await f.store.update('', rows => change(rows, global, published, 'create'))
  const apply = f.storage.modifyRecord.bind(f.storage)
  let written = false
  f.storage.modifyRecord = async (key, edit) => {
    if (!written && f.refs.get(first.rows[0]!.mcp!) === 'changed') {
      written = true
      throw new Error('commit failed')
    }
    return apply(key, edit)
  }
  await assert.rejects(f.store.update(first.revision, rows => change(rows, global,
    { ...published, value: 'changed' }, 'save')))
  assert(written)
  assert.deepEqual([...f.refs.values()],[token.value])
  assert.deepEqual(await f.store.read(),first)
})

test('model edits cannot opt into original names or modify an authorized public variable', () => {
  const rows: Row[] = []
  const input = { name: 'Region', value: 'east', secret: false, inject: true }
  change(rows, global, input, 'create')
  assert.deepEqual(processValues(rows, at), { Region: 'east' })
  assert.deepEqual(shellValues(rows, at), { DSH_OV_REGION: 'east' })
  assert.throws(() => setSession(rows, at, { name: 'DSH_OV_REGION', value: 'west' }))
  setSession(rows, at, { name: 'OTHER', value: 'other', inject: true })
  assert.deepEqual(processValues(rows, at), { Region: 'east' })
})

test('MCP reference stays stable on rotation and is revoked on unpublish or deletion', async () => {
  const { store, refs } = fixture()
  const first = await store.update('', rows => change(rows, global, { ...token, publish: true }, 'create'))
  const ref = first.rows[0]!.mcp!
  assert.match(ref, /^OV_ENV_[0-9A-F]{32}$/)
  assert.equal(refs.get(ref), token.value)
  const next = await store.update(first.revision, rows => change(rows, global, {
    name: 'Token', secret: false, publish: true, description: 'kept',
  }, 'save'))
  assert.equal(next.rows[0]!.secret, true)
  assert.equal(next.rows[0]!.value, token.value)
  assert(!JSON.stringify(metadata(next.rows[0]!)).includes(token.value))
  await store.update(next.revision, rows => change(rows, global, { ...token, value: 'rotated', publish: true }, 'save'))
  assert.deepEqual([...refs], [[ref, 'rotated']])
  await store.update(undefined, rows => change(rows, global, token, 'save'))
  assert.equal(refs.size, 0)
  await store.update(undefined, rows => change(rows, global, { ...token, publish: true }, 'save'))
  assert(!refs.has(ref))
  await store.update(undefined, rows => change(rows, global, token, 'delete'))
  assert.equal(refs.size, 0)
})

test('stale edits conflict, failed writes restore references, invalid records clear aliases', async () => {
  const { store, refs, snapshots, fail, corrupt } = fixture()
  const add = () => store.update('', rows => change(rows, global, { ...token, publish: true }, 'create'))
  const results = await Promise.allSettled([add(), add()])
  assert.deepEqual(results.map(r => r.status), ['fulfilled', 'rejected'])
  await store.update(undefined, rows => setSession(rows, at, { name: 'TEST', value: 'value' }))
  fail()
  await assert.rejects(store.update(undefined, rows => change(rows, global, { ...token, publish: true, value: 'new' }, 'save')))
  assert.deepEqual([...refs.values()], [token.value])
  assert.deepEqual(shellValues(store.rows, at), { DSH_OV_TEST: 'value' })
  corrupt()
  await assert.rejects(store.read())
  assert.deepEqual(store.rows, [])
  assert.deepEqual(snapshots.at(-1), [])
  await store.dispose()
  await assert.rejects(store.read())
})

test('independent prompts bind to the requesting session and only return completion status', async () => {
  const prompts = new Prompts()
  const { store, refs } = fixture()
  const controller = new AbortController()
  const fields = { reason: 'fixture', variables: [{ name: 'TOKEN' }, { name: 'SECOND' }, { name: 'OPTIONAL' }] }
  const result = prompts.request(at, fields, controller.signal, () => true)
  const info = prompts.poll(at.session)!
  assert(!JSON.stringify(info).includes(token.value))
  assert.equal(prompts.poll('s2'), null)
  assert.throws(() => prompts.request(at, fields, controller.signal, () => true))
  const input = { action: 'submit', id: info.id, session: info.session,
    values: [{ ...token, scope: 'workspace' }, { ...token, name: 'SECOND', scope: 'session', inject: true }] }
  await assert.rejects(prompts.answer(store, { ...input, session: 's2' }))
  await assert.rejects(prompts.answer(store, { ...input, values: [...input.values, input.values[0]] }))
  assert.equal(store.rows.length, 0)
  await prompts.answer(store, input)
  assert.equal(await result, 'Saved')
  assert.equal(refs.size, 0)
  assert.deepEqual(store.rows.map(metadata), [
    { ...workspace, name: 'TOKEN', secret: true, description: '' },
    { ...session, name: 'SECOND', secret: true, description: '', inject: true },
  ])
  assert.equal(prompts.poll(at.session), null)
  await assert.rejects(prompts.answer(store, input))
})

test('request cannot overwrite entries or survive cancellation, policy changes or shutdown', async () => {
  const prompts = new Prompts()
  const { store } = fixture()
  await store.update('', rows => change(rows, session, token, 'create'))
  const controller = new AbortController()
  let writable = true
  const request = () => prompts.request(at, { reason: 'fixture', variables: [{ name: 'TOKEN' }] },
    controller.signal, () => writable)
  const declined = request()
  const info = prompts.poll(at.session)!
  const submit = (scope: string) => prompts.answer(store, { action: 'submit', id: info.id, session: info.session,
    values: [{ name: 'TOKEN', scope, value: 'new' }] })
  await assert.rejects(submit('session'))
  writable = false
  await assert.rejects(submit('global'))
  await prompts.answer(store, { action: 'decline', id: info.id, session: info.session })
  assert.equal(await declined, 'Declined')
  writable = true
  const stopped = request()
  prompts.close()
  assert.equal(await stopped, 'Declined')
  const aborted = request()
  controller.abort()
  assert.equal(await aborted, 'Declined')
  assert.equal(prompts.poll(at.session), null)
  assert.deepEqual(store.rows.map(r => r.value), [token.value])
})

test('registered env tool obeys plan mode, roots subagents and removes deleted session values', async () => {
  const { storage } = fixture()
  let tool!: Extension
  let remove!: (input: { sessionIds: string[] }) => Promise<void>
  let close!: () => Promise<void>
  let plan = { active: true, pending: false }
  const root = { session: { header: { id: 'root' } }, ctx: { get: () => ({ get: () => plan }) } }
  const child = { ...root, session: { header: { id: 'child', origin: 'subagent' } } }
  const openvulcanToolbox = { register(_: unknown, tools: Extension[]) { tool = tools.find(item => item.name === 'env')! } }
  installEnvironment({
    credentials: storage,
    subagents: { rootOf: () => root },
    workspaceRegistry: { resolveBySession: () => ({ id: 'workspace' }) },
    on(name: string, handler: typeof remove) { if (name === 'workspace/session-deleted') remove = handler },
    openvulcanToolbox, inject() {},
    effect(init: () => typeof close) { close = init() },
  } as unknown as Parameters<typeof installEnvironment>[0])
  const run = async (args: Record<string, unknown>, agent = root) => {
    const exec = { agent, signal: new AbortController().signal } as unknown as ToolRunContext
    if (args.action === 'list') return (await tool.help({}, 'unavailable', exec) as { variables: unknown[] }).variables
    return tool.run(args, exec, () => {})
  }
  const set = { action: 'set_session', name: 'NAME', value: 'public' }
  assert.deepEqual(await run({ action: 'list' }), [])
  await assert.rejects(run(set))
  plan = { active: false, pending: true }
  await assert.rejects(run(set))
  plan = { active: false, pending: false }
  await assert.rejects(run({ action: 'request', reason: 'fixture', variables: [{ name: 'TOKEN' }] }, child))
  await assert.rejects(run({ ...set, inject: true }))
  await assert.rejects(run({ action: 'request', reason: 'fixture', variables: [{ name: 'TOKEN', inject: true }] }))
  await run(set, child)
  assert.deepEqual(await run({ action: 'list' }), [{ name: 'NAME', value: 'public', description: '',
    secret: false, scope: 'session', shell: 'DSH_OV_NAME' }])
  await remove({ sessionIds: ['root'] })
  assert.deepEqual(await run({ action: 'list' }, child), [])
  await close()
})
