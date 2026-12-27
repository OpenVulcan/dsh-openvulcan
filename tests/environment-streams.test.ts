import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { alias, managedName } from '../packages/environment/contracts.ts'
import { shellValues } from '../packages/environment/host.ts'
import { compileSecrets } from '../packages/environment/redaction.ts'
import { change, setSession, variableName, type Row } from '../packages/environment/store.ts'
import { guardStreams, type OutputAPI } from '../packages/environment/streams.ts'

test('literal, UTF-8, percent escapes and normalized multiline values survive every chunk split', () => {
  const secret = '◎/🔐_value?文'
  const compile = compileSecrets([secret, 'one\ntwo', 'three\r\nfour'])
  for (const value of [secret, encodeURIComponent(secret), 'one\r\ntwo', 'three\nfour']) {
    const input = Buffer.from('π:' + value + '/end')
    for (let i = 0; i <= input.length; i++) {
      const filter = compile()
      assert.equal(Buffer.concat([
        filter.push(input.subarray(0, i)), filter.push(input.subarray(i)), filter.end(true),
      ]).toString(), 'π:[redacted]/end')
    }
    const bytewise = compile()
    assert.equal(Buffer.concat([...Array.from(input, b => bytewise.push(Buffer.of(b))), bytewise.end(true)]).toString(),
      'π:[redacted]/end')
  }
})

test('immediate output retains just possible matches and drops an interrupted prefix', () => {
  const open = compileSecrets(['split-secret'])
  const left = open(), right = open()
  const normal = Buffer.alloc(1024 * 1024, 0x2e)
  assert.deepEqual(left.push(normal), normal)
  assert.equal(left.push(Buffer.from('ready|split-')).toString(), 'ready|')
  assert.equal(right.push(Buffer.from('done|split-')).toString(), 'done|')
  assert.equal(left.push(Buffer.from('secret')).toString(), '[redacted]')
  assert.equal(left.end(true).length, 0)
  assert.equal(right.end(false).toString(), '[redacted]')
  const prefix = open()
  assert.equal(prefix.push(Buffer.from('split-')).length, 0)
  assert.equal(prefix.end(true).toString(), 'split-')
})

test('overlapping and nested secrets never release a prefix containing an inner match', () => {
  const open = compileSecrets(['abc', 'bcde', 'abcdef', 'efghi', 'hi', '12', 'wx123yz'])
  for (const [plain, expected] of [
    ['abcde!', '[redacted]!'], ['!abcdefghi!', '![redacted]!'], ['wx12', 'wx[redacted]'],
    ['wx123yz', '[redacted]'], ['wx12!', 'wx[redacted]!'], ['abcabc', '[redacted][redacted]'],
  ] as const) {
    const filter = open()
    const chunks = Array.from(plain, c => filter.push(Buffer.from(c)))
    assert.equal(Buffer.concat([...chunks, filter.end(true)]).toString(), expected)
  }
  const prefix = open()
  assert.equal(prefix.push(Buffer.from('wx12')).length, 0)
  assert.equal(prefix.end(false).toString(), '[redacted]')
})

test('an explicit managed alias cannot shadow a secret or create duplicate public variables', () => {
  assert.equal(alias('Region'), alias(variableName('dsh_ov_region')))
  assert(managedName('dsH_OV_REGION'))
  assert(!managedName('REGION'))
  for (const name of ['DSH_SESSION_ID', 'DSH_OV_', 'dsh_shell', 'DSH_OV_2X']) assert.throws(() => variableName(name))
  const rows: Row[] = []
  const global = { scope: 'global', target: '' } as const
  const at = { workspace: 'workspace', session: 'session' }
  change(rows, global, { name: 'TOKEN', value: 'test-only', secret: true }, 'create')
  const publicEntry = { name: 'dsh_ov_TOKEN', value: 'plain', secret: false }
  assert.throws(() => change(rows, global, publicEntry, 'create'))
  assert.throws(() => setSession(rows, at, publicEntry))
  setSession(rows, at, { name: 'DSH_OV_REGION', value: 'example' })
  assert.deepEqual(shellValues(rows, at), { DSH_OV_REGION: 'example' })
})

test('original values stay out of unrelated sessions, unfiltered pipes and detached services', async () => {
  const calls: { env: Record<string, string> }[] = []
  const runtime = {
    spawn(spec: { env: Record<string, string> }) { calls.push(spec) },
    async spawnTerminal(spec: { env: Record<string, string> }) { calls.push(spec) },
  }
  const guard = guardStreams(runtime as unknown as Parameters<typeof guardStreams>[0], {} as OutputAPI)
  const spec = { env: { DSH_SHELL: '1', DSH_SESSION_ID: 'fixture' }, stdio: { stdout: 'pipe', stderr: 'pipe' } }
  const variables = { OptInName: 'example' }
  await guard.run('fixture', ['example'], async () => {
    runtime.spawn(spec)
    runtime.spawn({ ...spec, env: { ...spec.env, DSH_SESSION_ID: 'other' } })
    await runtime.spawnTerminal(spec)
    await runtime.spawnTerminal({ env: { DSH_PTY_SESSION_ID: 'pty', DSH_SESSION_ID: 'other', DSH_SHELL: '1' } })
  }, variables)
  guard.close()
  guard.run('fixture', ['example'], () => runtime.spawn(spec), variables)
  assert.equal(calls.length, 5)
  assert(calls.every(call => !('OptInName' in call.env)))
})

test('the stream decorator is scoped, survives cancellation and restores only its own methods', async () => {
  class Capture {
    text = ''
    sealed = false
    push(data: Buffer) { this.text += data.toString() }
    seal() { this.sealed = true }
  }
  const api = { OutputCollector: Capture, prepareManagedProcessBinding: () => ({}) } as unknown as OutputAPI
  const raw = {
    spawn(spec: { stdio: { stdout: unknown }; env: Record<string, string> }) {
      if (spec.stdio.stdout !== 'pipe') return null
      assert.equal(spec.env.OptIn, 'split-secret')
      const stdout = new PassThrough(), stderr = new PassThrough()
      stdout.write('before|split-')
      stderr.write('split-')
      const done = new Promise<void>(resolve => stderr.once('end', resolve))
      return { stdout, stderr, done, terminate() { stdout.end(); stderr.end() } }
    },
    spawnTerminal() {},
  }
  const original = raw.spawn
  const guard = guardStreams(raw as unknown as Parameters<typeof guardStreams>[0], api)
  const spec = { env: { DSH_SHELL: '1', DSH_SESSION_ID: 's' }, stdio: { stdout: {}, stderr: {} } }
  assert.equal(raw.spawn(spec), null)
  const run = guard.run('s', ['split-secret'], async () => {
    await Promise.resolve()
    assert.equal(raw.spawn({ ...spec, env: { ...spec.env, DSH_SESSION_ID: 'other' } }), null)
    return raw.spawn(spec)
  }, { OptIn: 'split-secret' })
  assert(!('OptIn' in spec.env))
  const wrapped = await run as unknown as { terminate(): void; done: Promise<void>; collected: Record<'stdout' | 'stderr', Capture> }
  const later = () => {}
  raw.spawnTerminal = later
  guard.close()
  assert.equal(raw.spawn, original)
  assert.equal(raw.spawnTerminal, later)
  wrapped.terminate()
  await wrapped.done
  assert(wrapped.collected.stdout.sealed && wrapped.collected.stderr.sealed)
  assert.equal(wrapped.collected.stdout.text, 'before|[redacted]')
  assert.equal(wrapped.collected.stderr.text, '[redacted]')
})
