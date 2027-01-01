import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { State } from '../packages/collaboration/assistant/core/state.ts'
import { CrewStore } from '../packages/collaboration/assistant/core/cobot-crew-store.ts'
import { crewPortraits } from '../packages/collaboration/assistant/core/crew-portraits.ts'
import { portraitId, portraitIds, portraitKey } from '../packages/collaboration/assistant/core/portrait-ids.ts'

function fixture(t) {
  const path = mkdtempSync(join(tmpdir(), 'ov-portrait-'))
  const state = new State(path)
  t.after(() => { state.close(); rmSync(path, { recursive: true, force: true }) })
  const store = new CrewStore(state)
  const member = store.saveBot({ name: 'Implementation', role: 'engineer', instructions: 'hidden-context', avatar: 15 })
  const logs = []
  const service = {
    list: async () => [{ id: 'model', label: 'Image' }],
    async generate(id, prompt, signal, check) {
      assert.equal(id, 'model')
      check()
      logs.push(prompt)
      return 'data:image/png;base64,AA=='
    },
  }
  const memory = { ctx: { get: () => service }, state, writable: () => true }
  const open = () => true
  const handler = crewPortraits(memory, store, open)
  const call = (room, action, args = {}) => handler({ action, room, ...args }, new AbortController().signal)
  const read = async room => (await call(room, 'portrait')).portrait
  const design = async room => call(room, 'designPortrait', { revision: (await read(room)).revision, target: 'model', style: 'triangle' })
  return { state, store, member, memory, service, call, read, design, logs }
}

test('all legacy Bot portraits resolve to the new gallery without rewriting profile data', async t => {
  const { member, store, read } = fixture(t)
  for (let id = 0; id <= 15; id++) assert(portraitIds.includes(portraitId(id)))
  assert.equal((await read(member.id)).preset, portraitId(member.avatar))
  assert.equal(store.bots().find(bot => bot.id === member.id).avatar, member.avatar)
})

test('main and private Bot portraits use public fields only and require an explicit per-room commit', async t => {
  const { member, store, read, call, design, logs, state } = fixture(t)
  for (const room of ['cobot', member.id]) {
    const before = await read(room)
    const result = await design(room)
    const { preview: draft } = await call(room, 'portraitModels')
    assert.equal(draft.token, result.token)
    assert.deepEqual(await read(room), before)
    const other = room === 'cobot' ? member.id : 'cobot'
    await assert.rejects(call(other, 'setPortrait', { token: draft.token, revision: (await read(other)).revision }), /conflict/)
    const params = { token: draft.token, revision: before.revision }
    await call(room, 'setPortrait', params)
    assert.equal((await read(room)).image, draft.image)
    assert(!JSON.stringify(store.bots()).includes('data:image'))
    await assert.rejects(call(room, 'setPortrait', params), /conflict/)
  }
  assert(logs.some(prompt => prompt.includes(member.role)))
  assert(logs.every(prompt => prompt.includes('triangle') && !prompt.includes('hidden-context')))
  store.saveBot({ id: member.id, name: 'Reviewer' })
  assert((await read(member.id)).image)
  store.remove(member.id)
  assert.equal(state.get(portraitKey(member.id)), undefined)
  assert((await read('cobot')).image)
})

test('a stale preview or untrusted image cannot replace an applied Bot portrait', async t => {
  const { member, read, call, design } = fixture(t)
  const { id } = member
  const { revision } = await read(id)
  await assert.rejects(call(id, 'setPortrait', { revision, image: 'file:///test' }), /invalid_input/)
  await assert.rejects(call(id, 'setPortrait', { revision, preset: 500 }), /invalid_input/)
  const draft = await design(id)
  await call(id, 'setPortrait', { revision, preset: portraitIds[0] })
  await assert.rejects(call(id, 'setPortrait', { revision, token: draft.token }), /conflict/)
  assert.equal((await read(id)).preset, portraitIds[0])
  await assert.rejects(design('missing'), /invalid_input/)
})

test('design is unavailable without a renderer or write access and rejects duplicate generation', async t => {
  const { memory, service, design, call, read } = fixture(t)
  const before = await read('cobot')
  memory.ctx.get = () => undefined
  assert.deepEqual(await call('cobot', 'portraitModels'), { models: [] })
  await assert.rejects(design('cobot'), /avatar_unavailable/)
  memory.ctx.get = () => service
  let finish
  service.generate = () => new Promise(resolve => { finish = resolve })
  const first = design('cobot')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal((await call('cobot', 'portraitModels')).pending, true)
  await assert.rejects(design('cobot'), /conflict/)
  memory.writable = () => false
  finish('data:image/png;base64,AA==')
  await assert.rejects(first, /read_only/)
  await assert.rejects(design('cobot'), /read_only/)
  assert.deepEqual(await read('cobot'), before)
})

test('a preview survives navigation until discarded, with no silent second paid call', async t => {
  const { design, call, read, logs } = fixture(t)
  const room = 'cobot'
  const { revision } = await read(room)
  const { token } = await design(room)
  await assert.rejects(design(room), /conflict/)
  assert.equal((await call(room, 'portraitModels')).preview.token, token)
  await call(room, 'discardPortrait', { revision, token })
  assert.equal((await call(room, 'portraitModels')).preview, undefined)
  await assert.rejects(call(room, 'setPortrait', { revision, token }), /conflict/)
  assert.equal(logs.length, 1)
})
