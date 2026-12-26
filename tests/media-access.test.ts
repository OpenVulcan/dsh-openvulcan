import { strict as assert } from 'node:assert'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import type { LlmConfigurableProvider } from '@deepseek-ai/dsh-llm/types'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import { hasOpenAIKey, imageFiles, openAIKey } from '../packages/media/access.ts'

function native(profile: object, row = false) {
  const route: LlmConfigurableProvider = {
    provider: 'openai', displayName: 'OpenAI', settingsNs: 'native', declared: false,
    settingsPath: row ? [] : ['providers', 'openai'], defaultBaseURL: 'https://api.openai.com/v1',
    nativeAuth: { env: ['OPENAI_API_KEY'], oauth: true },
  }
  const routes = [route]
  const records = new Map<string, { kind: 'api-key' | 'grant'; key?: string }>()
  const refs = new Map([['OPENAI_API_KEY', 'ambient']])
  const reads: string[] = []
  const ctx = {
    llm: { listConfigurableProviders: () => routes },
    settings: { describe: () => [{ ns: route.settingsNs, value: row ? profile : { providers: { openai: profile } } }] },
    credentials: {
      describeRecord: (id: string) => ({ configured: records.has(id), kind: records.get(id)?.kind }),
      describe: (name: string) => ({ configured: refs.has(name) }),
      readRecord(id: string) { reads.push(id); return records.get(id) },
      resolve(name: string) { reads.push(name); return { value: refs.get(name) } },
    },
  } as unknown as Context
  return { ctx, route, routes, records, refs, reads }
}

test('explicit references never fall back to stored or ambient accounts, and discovery never reads a key', async () => {
  for (const row of [false, true]) {
    const { ctx, records, refs, reads } = native({ apiKeyEnv: 'CUSTOM_KEY' }, row)
    records.set('llm-pi-ai/openai', { kind: 'api-key', key: 'stored' })
    assert.equal(await hasOpenAIKey(ctx), false)
    refs.set('CUSTOM_KEY', '  project  ')
    assert.equal(await hasOpenAIKey(ctx), true)
    assert.deepEqual(reads, [])
    assert.equal(await openAIKey(ctx), 'project')
    refs.delete('CUSTOM_KEY')
    await assert.rejects(openAIKey(ctx))
    assert.deepEqual(reads, ['CUSTOM_KEY', 'CUSTOM_KEY'])
  }
})

test('native stored keys take precedence, but an OAuth grant prevents ambient discovery', async () => {
  const { ctx, records, reads } = native({})
  const id = 'llm-pi-ai/openai'
  records.set(id, { kind: 'grant' })
  assert.equal(await hasOpenAIKey(ctx), false)
  assert.deepEqual(reads, [])
  await assert.rejects(openAIKey(ctx))
  records.set(id, { kind: 'api-key', key: 'stored' })
  assert.equal(await hasOpenAIKey(ctx), true)
  assert.equal(await openAIKey(ctx), 'stored')
  assert.deepEqual(reads, [id, id])
  records.delete(id)
  assert.equal(await openAIKey(ctx), 'ambient')
})

test('reject ambiguous and modified routes before credential reads and suppress private diagnostics', async () => {
  const duplicate = native({})
  duplicate.routes.push(duplicate.route)
  const codex = native({})
  codex.route.provider = 'openai-codex'
  for (const { ctx, reads } of [duplicate, codex, native({ baseURL: 'https://example.invalid' }),
    native({ headers: { authorization: 'override' } }), native({ apiKeyEnv: 'invalid ref' })]) {
    assert.equal(await hasOpenAIKey(ctx), false)
    await assert.rejects(openAIKey(ctx))
    assert.deepEqual(reads, [])
  }
  const { ctx } = native({})
  ctx.credentials.resolve = async () => { throw new Error('private-marker') }
  await assert.rejects(openAIKey(ctx), error => !String(error).includes('private-marker'))
})

async function workspace(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-media-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const fs = new LocalFileSystem(new Context(), { cwd: tmpdir(), diffBasisMaxBytes: 1024 })
  const state = { active: false, mode: 'workspace-write' }
  const ctx = {
    fs, workingDirectory: { ensure: async () => cwd },
    get: (key: string) => key === 'planMode' ? { get: () => state } : undefined,
    sandboxPolicy: { resolve: () => ({ mode: state.mode, workspaceRoot: cwd }) },
  } as unknown as Context
  const controller = new AbortController()
  const exec = { signal: controller.signal, agent: { session: {} } } as ToolRunContext
  return { cwd, ctx, exec, controller, state }
}

test('local byte I/O uses the session cwd, honors byte limits and never overwrites', async t => {
  const { cwd, ctx, exec } = await workspace(t)
  const bytes = Uint8Array.of(0, 1, 255)
  const files = await imageFiles(ctx, exec, 'out/result.png')
  await files.write(bytes)
  assert.deepEqual([...await files.read('./out/result.png', bytes.length)], [...bytes])
  await assert.rejects(files.read('out/result.png', bytes.length - 1))
  await assert.rejects(imageFiles(ctx, exec, 'out/result.png'))
  const pending = await imageFiles(ctx, exec, 'pending.png')
  await writeFile(join(cwd, 'pending.png'), 'other')
  await assert.rejects(pending.write(bytes))
  assert.equal(await readFile(join(cwd, 'pending.png'), 'utf8'), 'other')
})

test('block path traversal, absolute paths, and symlinks before reading or writing', async t => {
  const { cwd, ctx, exec } = await workspace(t)
  await mkdir(join(cwd, 'src'))
  await writeFile(join(cwd, 'src', 'source.png'), 'data')
  await symlink(join(cwd, 'src'), join(cwd, 'link'), 'junction')
  const files = await imageFiles(ctx, exec, 'allowed.png')
  for (const path of ['../escape.png', 'src/../../escape', 'C:relative', 'src/..', '~/file', './~/file',
    'src/source.png:ads', 'con.png',
    join(cwd, 'src', 'source.png'), 'link/source.png']) {
    await assert.rejects(files.read(path, 8))
    await assert.rejects(imageFiles(ctx, exec, path))
  }
  await assert.rejects(imageFiles(ctx, exec, 'link/new.png'))
  const pending = await imageFiles(ctx, exec, 'future/new.png')
  await symlink(join(cwd, 'src'), join(cwd, 'future'), 'junction')
  await assert.rejects(pending.write(Uint8Array.of(1)))
})

test('discard input bytes if a file changes before upload', async t => {
  const { cwd, ctx, exec } = await workspace(t)
  const files = await imageFiles(ctx, exec, 'result.png')
  const path = join(cwd, 'input.png')
  await writeFile(path, 'first')
  const read = ctx.fs.readBytes.bind(ctx.fs)
  ctx.fs.readBytes = async (...args) => {
    const bytes = await read(...args)
    await writeFile(path, 'changed')
    return bytes
  }
  await assert.rejects(files.read('input.png', 64))
})

test('sandbox, cancellation, planning and host selection guard image operations', async t => {
  const { ctx, exec, state, controller } = await workspace(t)
  const files = await imageFiles(ctx, exec, 'result.png')
  const run = () => imageFiles(ctx, exec, 'result.png')
  await assert.rejects(imageFiles(ctx, { ...exec, host: { id: 'remote' } } as ToolRunContext, 'result.png'))
  state.mode = 'read-only'
  await assert.rejects(run())
  await assert.rejects(files.write(Uint8Array.of(1)))
  state.mode = 'workspace-write'
  state.active = true
  await assert.rejects(run())
  state.active = false
  controller.abort()
  await assert.rejects(run())
})
