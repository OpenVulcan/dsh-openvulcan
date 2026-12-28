import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MediaModel, MediaProvider } from '../packages/media/catalog.ts'
import { mediaTree } from '../packages/model-manager/media-tree.ts'

function entry(key: string, operation?: MediaModel['operation']): MediaModel {
  return { key, operation, id: 'same-id', name: 'Model', actions: [], quality: [], formats: [],
    maxImages: 0, mask: false, markup: false }
}

test('media nodes preserve provider keys and count all eligible entries for identical model IDs', () => {
  const first = { ...entry('a/images'), actions: ['generate', 'edit'] as MediaModel['actions'] }
  const second = entry('b/images', 'image_gen')
  const providers: MediaProvider[] = [
    { id: 'a', name: 'A', models: [first, entry('a/voice', 'transcribe')] },
    { id: 'b', name: 'B', models: [second, entry('b/video', 'video_gen')] },
  ]
  const tree = mediaTree(providers)
  const images = tree.get('image_gen')!
  assert.equal(images.available, 2)
  assert.equal(images.total, 2)
  assert.deepEqual(images.providers.flatMap(p => p.models), [first, second])
  assert.equal(tree.get('transcribe')!.available, 1)
  assert.equal(tree.get('video_gen')!.total, 1)
  assert.equal(tree.get('video_read')!.total, 0)
  assert.equal(tree.get('audio_read')!.total, 0)
  assert.equal(mediaTree([]).get('image_gen')!.total, 0)
})

test('a search provider does not imply fetch and a vision provider does not imply generation', () => {
  const tree = mediaTree([{ id: 'plan', name: 'Plan', models: [
    entry('find', 'search'), entry('read', 'vision'), entry('voice', 'speech'), entry('empty'),
  ] }])
  for (const id of ['search', 'vision', 'speech'] as const) assert.equal(tree.get(id)!.available, 1)
  for (const id of ['fetch', 'image_gen', 'transcribe'] as const) assert.equal(tree.get(id)!.total, 0)
})

test('available media follows account readiness independently of switches and provider siblings', () => {
  const plan = entry('plan/audio', 'audio_read')
  const api = { ...entry('api/audio', 'audio_read'), unavailable: true }
  const providers = [
    { id: 'plan', name: 'Plan', models: [plan, entry('plan/voice', 'speech')] },
    { id: 'api', name: 'API', models: [api] },
  ]
  const ready = mediaTree(providers)
  assert.deepEqual(ready.get('audio_read')?.providers.flatMap(p => p.models), [plan])
  assert.equal(ready.get('audio_read')?.available, 1)
  assert.equal(ready.get('speech')?.total, 1)
  const all = mediaTree(providers, true).get('audio_read')!
  assert.equal(all.total, 2)
  assert.equal(all.available, 1)
  plan.unavailable = true
  assert.equal(mediaTree(providers).get('audio_read')?.total, 0)
  assert.equal(mediaTree(providers, true).get('audio_read')?.available, 0)
})
