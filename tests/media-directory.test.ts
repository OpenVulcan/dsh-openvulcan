import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import type { MediaProvider, MediaModel } from '../packages/media/catalog.ts'
import type { DirectoryRemote } from '../packages/harness/directory.ts'
import type { ModelRemote } from '../packages/harness/providers.ts'
import { section } from '../packages/core/catalog.ts'
import { mediaSteps, mediaStream, readMediaStream } from '../packages/model-catalog/media-stream.ts'
import { MediaDirectory } from '../packages/model-manager/media-directory.ts'
import { WebDirectory } from '../packages/model-manager/web-directory.ts'

function directory(id: string): MediaProvider[] {
  const model: MediaModel = { id, key: id, name: id, operation: 'speech', actions: [],
    quality: [], formats: [], maxImages: 0, mask: false, markup: false }
  return [{ id, name: id, models: [model, { ...model, key: id + '-off', unavailable: true }] }]
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(accept => { resolve = accept })
  return { promise, resolve }
}

function waitFor(store: MediaDirectory, predicate: () => boolean) {
  return new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => { off(); reject(new Error('Directory state timed out.')) }, 3000)
    const check = () => {
      if (predicate()) { clearTimeout(timeout); off(); resolve() }
    }
    const off = store.subscribe(check)
    check()
  })
}

test('media stream delivers phases before the catalog and rejects incomplete or failed responses', async () => {
  const gate = deferred<void>()
  const ready = deferred<void>()
  const phases: string[] = []
  const result = readMediaStream(mediaStream(async notify => {
    for (const phase of mediaSteps) notify(phase)
    await gate.promise
    return directory('a')
  }), phase => {
    phases.push(phase)
    if (phase === mediaSteps.at(-1)) ready.resolve()
  })
  await ready.promise
  assert.deepEqual(phases, mediaSteps)
  gate.resolve()
  assert.deepEqual(await result, directory('a'))
  await assert.rejects(readMediaStream(mediaStream(async () => { throw new Error('private') }), () => {}))
  await assert.rejects(readMediaStream(new Response('{"step":"mediaLoadModels"}\n', {
    headers: { 'Content-Type': 'application/x-ndjson' },
  }), () => {}))
  assert.deepEqual(await readMediaStream(Response.json(directory('legacy')), () => {}), directory('legacy'))
})

test('entry, settings and remounts share a pending catalog and both trees, voice retries stay separate', async t => {
  const gate = deferred<Response>()
  const calls: string[] = []
  let voice = 0
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body))
    calls.push(action)
    if (action === 'media') return gate.promise
    return ++voice === 1 ? new Response(null, { status: 503 }) : Response.json({})
  })
  const store = new MediaDirectory()
  store.watch(false)()
  const leave = store.watch(true)
  gate.resolve(Response.json(directory('a')))
  await waitFor(store, () => !!store.snapshot().directory && !!store.snapshot().voiceFailed)
  const saved = store.snapshot().directory!
  assert.equal(saved.available.get('speech')!.total, 1)
  assert.equal(saved.support.get('speech')!.total, 2)
  store.invalidateVoice()
  await waitFor(store, () => !!store.snapshot().voices)
  leave()
  store.watch(true)()
  assert.equal(store.snapshot().directory, saved)
  assert.deepEqual(calls, ['media', 'voice-providers', 'voice-providers'])
})

test('account changes supersede pending reads, while themes and selection changes preserve the cache', async t => {
  const old = deferred<Response>()
  const calls: boolean[] = []
  const listeners = new Map<string, (ns?: string) => void>()
  const store = new MediaDirectory()
  t.after(store.attach({ $on: (event: string, listener: () => void) => {
    listeners.set(event, listener)
    return () => listeners.delete(event)
  } } as unknown as DirectoryRemote))
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => {
    const { refresh } = JSON.parse(String(init.body))
    calls.push(refresh)
    if (calls.length === 1) return old.promise
    if (calls.length === 3) return new Response(null, { status: 503 })
    return Response.json(directory(String(calls.length)))
  })
  const configure = (value: Record<string, string | Record<string, string | boolean>>) => store.configure([{ ns: section, value }])
  configure({})
  const leave = store.watch(false)
  listeners.get('credentials/record-updated')!()
  listeners.get('llm/models-updated')!()
  await waitFor(store, () => !!store.snapshot().directory)
  old.resolve(Response.json(directory('old')))
  await tick()
  const saved = store.snapshot().directory
  assert.equal(saved?.providers[0]?.id, '2')
  listeners.get('settings/document-updated')!(section)
  listeners.get('settings/document-updated')!('locale')
  configure({ skin: 'vulcan-dark', mediaPreferences: { speech: 'different' } })
  assert.equal(store.snapshot().directory, saved)
  store.refresh()
  store.refresh()
  await waitFor(store, () => !!store.snapshot().failed)
  assert.equal(store.snapshot().directory, saved)
  configure({ modelAccounts: { disabled: false } })
  await waitFor(store, () => store.snapshot().directory?.providers[0]?.id === '4')
  leave()
  configure({ mediaManifest: 'changed' })
  assert.equal(store.snapshot().directory, undefined)
  assert.deepEqual(calls, [false, false, true, false])
})

test('search and fetch share the optional host registry and react to provider changes', async () => {
  const registry = new WebDirectory()
  let reads = 0
  let change!: () => void
  const detach = registry.attach({
    $on: (_: string, refresh: () => void) => { change = refresh; return () => {} },
    web: { listProviders: async () => { reads++; return { ok: true, value: { search: [], fetch: [] } } } },
  } as unknown as ModelRemote)
  assert.equal(reads, 0)
  registry.subscribe(() => {})()
  const leave = registry.subscribe(() => {})
  await tick()
  assert.equal(reads, 1)
  assert.ok(registry.snapshot())
  change()
  await tick()
  assert.equal(reads, 2)
  leave()
  detach()
  assert.equal(registry.snapshot(), undefined)
})
