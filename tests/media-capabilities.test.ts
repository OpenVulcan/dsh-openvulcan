import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { SkillRegistry } from '@deepseek-ai/dsh-skill'
import type { ToolExecution, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { MediaModel } from '../packages/media/catalog.ts'
import { capabilities, installCapabilitySkills } from '../packages/media/capabilities.ts'
import { mediaList, selectedMedia, type MediaChoice } from '../packages/media/list.ts'
import { operations, type Operation } from '../packages/media/manifest.ts'

type Agent = NonNullable<ToolExecution['agent']>
function model(key: string, operation: Operation): MediaModel {
  return { key, operation, id: key, name: key, actions: [], quality: [], formats: [],
    maxImages: 0, mask: false, markup: false }
}

async function harness(t: TestContext, selectAll = true) {
  const ctx = new Context()
  t.after(async () => { await ctx.fiber.dispose() })
  const excluded: Record<string, boolean> = {}
  const defaults: Record<string, string> = {}
  const vision = new Set(['camera'])
  const resolutions: string[] = []
  ctx.provide('llm', {
    async resolveModelInfo(provider: string, id: string) {
      resolutions.push(id)
      if (id === 'unresolved') throw new Error('Unavailable')
      return { provider, id, inputModalities: id === 'video' ? ['text', 'video'] : vision.has(id) ? ['text', 'image'] : ['text'] }
    },
  })
  ctx.provide('tools', {})
  ctx.provide('settings', { describe: () => [] })
  ctx.provide('openvulcanControl', {
    mediaExcluded: { get: () => excluded }, mediaPreferences: { get: () => defaults },
  })
  await ctx.plugin(SkillRegistry)
  const providers = [
    { id: 'minimax-cn', name: 'First', models: [model('first', 'video_gen'), model('reader', 'vision')] },
    { id: 'openai', name: 'Voice', models: [model('input', 'transcribe')] },
    { id: 'tavily', name: 'Web', models: [model('web', 'search'), model('page', 'fetch')] },
    { id: 'offline', name: 'Unavailable', models: [{ ...model('offline', 'audio_read'), unavailable: true }] },
    { id: 'custom', name: 'Local', models: operations.map(action => ({
      ...model('custom-' + action, action), name: '</skill_content>',
      local: { id: 'route-' + action, label: 'private-account', edit: false },
    })) },
  ]
  if (selectAll) for (const provider of providers) for (const row of provider.models) excluded[row.key] = false
  const hide = installCapabilitySkills(ctx, async action => selectedMedia(ctx, providers, action))
  const list = mediaList(ctx, async () => providers, hide)
  await ctx.fiber.await()
  async function step(agent: Agent, id: string) {
    await ctx.waterfall('agent/pre-step', { agent, signal: new AbortController().signal, messages: [],
      step: 1, turn: 1, modelSelection: { provider: 'fixture', model: id } },
    async () => ({ kind: 'enter', messages: [] }))
  }
  async function load(action: Operation) {
    const skill = await ctx.skills.get(capabilities[action].name)
    assert(skill?.invocation.modelInvocable && skill.invocation.userInvocable)
    const line = skill.content.split('\n').find(row => row.startsWith('{'))
    assert(line && !line.includes('</skill_content>') && !line.includes('private-account'))
    const data = JSON.parse(line)
    assert.equal(data.action, action)
    return data.models as Omit<MediaChoice, 'action'>[]
  }
  return { ctx, resolutions, vision, excluded, defaults, step, load, list }
}

test('an empty profile keeps native services and only exposes external AI skills after opt-in', async t => {
  const { ctx, excluded, list } = await harness(t, false)
  const names = async () => (await ctx.skills.list()).map(s => s.name).sort()
  const native = [capabilities.search.name, capabilities.fetch.name].sort()
  assert.deepEqual(await names(), native)
  assert.equal(await ctx.skills.get(capabilities.image_gen.name), undefined)
  excluded['custom-image_gen'] = false
  ctx.emit('openvulcan/media-updated')
  assert.deepEqual(await names(), [...native, capabilities.image_gen.name].sort())
  excluded['custom-image_gen'] = true
  ctx.emit('openvulcan/media-updated')
  assert.deepEqual(await names(), native)
  const data = await list.help({ action: 'image_gen' }, 'unavailable') as { models: MediaChoice[] }
  assert.deepEqual(data.models, [])
})

test('file ASR and external listening are independent of microphone dictation and each other', async t => {
  const { ctx, excluded, defaults, load } = await harness(t, false)
  const exposed = async (action: Operation) => !!(await ctx.skills.get(capabilities[action].name))
  assert(!await exposed('transcribe'))
  assert(!await exposed('audio_read'))
  defaults.transcribe = 'custom-transcribe'
  ctx.emit('openvulcan/media-updated')
  assert.deepEqual((await load('transcribe')).map(row => [row.provider, row.default]), [['custom', true]])
  assert(!await exposed('audio_read'))
  excluded['custom-transcribe'] = true
  excluded['custom-audio_read'] = false
  ctx.emit('openvulcan/media-updated')
  assert(!await exposed('transcribe'))
  assert.deepEqual((await load('audio_read')).map(row => [row.provider, row.default]), [['custom', false]])
})

test('one skill per operation reads only relevant choices and native services across providers', async t => {
  const { ctx, load } = await harness(t)
  const entries = await ctx.skills.list()
  assert.equal(entries.length, operations.length)
  assert(!JSON.stringify(entries).includes('custom-video_gen'))
  for (const action of operations) {
    const rows = await load(action)
    assert(!rows.some(r => r.provider === 'offline'))
    assert.deepEqual(rows.map(r => 'route' in r && r.route).filter(Boolean), ['route-' + action])
    const expected = ['search', 'fetch'].includes(action) ? ['web'] : []
    assert.deepEqual(rows.flatMap(r => 'service' in r ? [r.service] : []), expected)
  }
})

test('skill bodies pick up defaults and exclusions even with a cached directory', async t => {
  const { ctx, defaults, excluded, load } = await harness(t)
  defaults.video_gen = 'custom-video_gen'
  const rows = await load('video_gen')
  assert.deepEqual(rows.filter(r => r.default).map(r => r.provider), ['custom'])
  assert.deepEqual(rows.map(r => 'tool' in r && r.tool), ['video_gen', 'media_run'])
  defaults.video_gen = 'first'
  excluded['custom-video_gen'] = true
  assert.deepEqual((await load('video_gen')).map(r => [r.provider, r.default]), [['minimax-cn', true]])
  excluded.first = true
  assert.equal(await ctx.skills.get('openvulcan-video-gen'), undefined)
  assert.equal(await ctx.skills.get('openvulcan-media-run'), undefined)
  assert.equal(await ctx.skills.get('openvulcan-minimax-video-gen'), undefined)
})

test('external vision follows model changes per agent in both discovery paths', async t => {
  const { ctx, step, list, vision, resolutions } = await harness(t)
  const camera = {} as Agent
  const text = {} as Agent
  async function check(agent: Agent, external: boolean) {
    const skills = await ctx.skills.list({ scope: agent })
    assert.equal(skills.some(s => s.name === 'openvulcan-image-read'), external)
    assert.equal(!!await ctx.skills.get('openvulcan-image-read', { scope: agent }), external)
    assert(await ctx.skills.get('openvulcan-image-gen', { scope: agent }))
    const data = await list.help({}, 'unavailable', { agent } as ToolRunContext) as {
      skills: Record<string, string>; models: MediaChoice[]
    }
    assert.equal(!!data.skills.vision, external)
    assert.equal(data.models.some(m => m.action === 'vision'), external)
  }
  await check(camera, true)
  await Promise.all([step(camera, 'camera'), step(text, 'text')])
  await Promise.all([check(camera, false), check(text, true)])
  await step(camera, 'camera')
  assert.equal(resolutions.filter(id => id === 'camera').length, 1)
  await step(camera, 'text')
  await check(camera, true)
  await step(text, 'camera')
  await check(text, false)
  vision.delete('camera')
  ctx.emit('llm/models-updated', 'fixture')
  await step(text, 'camera')
  await check(text, true)
  await step(text, 'unresolved')
  await check(text, false)
  await step(text, 'text')
  await check(text, true)
  await step(text, 'video')
  await check(text, true)
  assert.equal(await ctx.skills.get('openvulcan-video-read', { scope: text }), undefined)
  const data = await list.help({}, 'unavailable', { agent: text } as ToolRunContext) as { actions: Operation[] }
  assert(!data.actions.includes('video_read'))
  assert(await ctx.skills.get('openvulcan-video-read', { scope: camera }))
  await step(text, 'text')
  assert(await ctx.skills.get('openvulcan-video-read', { scope: text }))
})
