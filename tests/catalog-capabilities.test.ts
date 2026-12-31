import assert from 'node:assert/strict'
import { test } from 'node:test'
import { designInputs, designGranted, type DesignGrants } from '../packages/accounts/open-design.ts'
import { designMediaModels } from '../packages/accounts/design-directory.ts'
import { gateways } from '../packages/accounts/services.ts'
import { designAudioInput } from '../packages/media/design-audio.ts'
import { designReaders, verifiedDesignInput } from '../packages/media/design-input.ts'
import { allowsFirstFrame, videoOptions, videoSpec } from '../packages/media/design-video.ts'
import { formatLimits } from '../packages/media/design-plans.ts'
import type { InputCheck, ModelSpec } from '../packages/model-catalog/runtime.ts'
import { seedCatalog } from './seed-catalog.ts'

test('input checks follow the catalog, not a model ID, another protocol or the account listing', () => {
  const catalog = seedCatalog()
  const doc = catalog.provider('open-design')!
  const entry = doc.entries.find(e => e.binding.providerId === doc.provider)!
  const id = 'future-model'
  const grants: DesignGrants = { models: new Map([[id, 'chat']]), withoutImage: new Set(),
    inputs: new Map([[id, ['audio', 'video']]]) }
  const check: InputCheck = { tested: '2026-01-01', api: 'openai-completions', method: 'spoken-challenge',
    status: 'passed', format: 'wav' }
  const checks: InputCheck[] = []
  const spec: ModelSpec = { id, api: check.api, name: id, contextWindow: 100, maxContextWindow: 100,
    input: ['text'], reasoningEfforts: [], capabilities: { inputs: [{ kind: 'audio', formats: ['wav'], checks }] } }
  entry.models = [spec]
  const readers = () => designReaders(doc)
  assert(readers().some(m => m.id === id && m.unverified))
  assert.deepEqual(designInputs(grants, spec), [])
  checks.push(check)
  assert.deepEqual(designInputs(grants, spec), ['audio'])
  assert.equal(designGranted(undefined, id, 'audio', spec), false)
  assert.equal(designGranted(grants, 'another-model', 'audio', spec), false)
  assert.equal(designGranted(grants, id, 'audio', spec), true)
  assert(!verifiedDesignInput(spec, 'audio', 'mp3'))
  assert.deepEqual(designAudioInput(spec)?.audioFormats, ['wav'])
  checks.push({ ...check, tested: '2026-01-02', status: 'upstream_error', http: 400 })
  assert.deepEqual(designInputs(grants, spec), [])
  assert.deepEqual(readers(), [])
  checks.push({ ...check, tested: '2026-01-03', api: 'openai-responses' })
  assert.deepEqual(readers(), [])
  checks.push({ ...check, tested: '2026-01-03' })
  assert(readers().some(m => m.id === id && !m.unverified))
  assert.equal(designGranted(grants, id, 'audio', spec), true)
  assert.deepEqual(designInputs({ ...grants, inputs: new Map() }, spec), [])
  delete spec.capabilities
  assert.deepEqual(readers(), [])
})

test('both sign-in methods follow offer changes without inferring video permissions from price or ID', () => {
  const catalog = seedCatalog()
  const doc = catalog.provider('open-design')!
  const id = 'future-video'
  const generation = { resolutions: ['720p'], ratios: ['1:1'], duration: [2, 5] as [number, number],
    firstFrame: 'allowMissingRole' as const, offer: 'event' }
  const limit = { plans: ['Example'], resolution: '720p', seconds: 20 }
  const credits = { shared: true, baseOnly: ['Starter'], base: 'Demo', overflow: 'premium' as const, premiumDirect: ['Example'] }
  doc.plans = { credits, offers: [{ id: 'event', limits: [limit] }] }
  doc.media = [{ providerId: doc.provider, models: [{ id, name: id, generation, action: 'video_gen', billing: 'api' }] }]
  const services = gateways(catalog).filter(s => s.owner === doc.provider)
  assert.equal(services.length, 2)
  assert(services.every(s => s.credits?.base === credits.base))
  const rules = () => designMediaModels(catalog).find(m => m.id === id)!.generation!
  const data = { max_input_images: 1, resolutions: { values: ['720p', '1080p'] },
    ratios: { values: ['1:1', 'adaptive'] }, durations: { values: [5, 20] } }
  const video = videoSpec(data)!
  assert(allowsFirstFrame(rules(), video))
  assert(!allowsFirstFrame(rules(), videoSpec({ ...data, supported_image_roles: [] })))
  assert(!allowsFirstFrame(rules(), videoSpec({ ...data, max_input_images: 0 })))
  assert.deepEqual(videoOptions(rules(), video), { duration: [5], resolution: ['720p'], ratio: ['1:1'] })
  assert.match(formatLimits(rules().limits!), /20s/)
  limit.seconds = 3
  assert.match(formatLimits(rules().limits!), /3s/)
  assert.deepEqual(videoOptions(rules(), video)?.duration, [5])
  const signed = doc.media.flatMap(m => m.models).find(m => m.id === id)!.generation!
  signed.firstFrame = 'advertised'
  assert(!allowsFirstFrame(rules(), video))
  assert(allowsFirstFrame(rules(), videoSpec({ ...data, supported_image_roles: ['first_frame'] })))
  signed.ratios = ['adaptive']
  assert.deepEqual(videoOptions(rules(), video)?.ratio, ['adaptive'])
})
