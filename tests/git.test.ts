import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdtemp, writeFile, rm, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { history, metadata, operate, preview, status, type Git } from '../packages/git/repository.ts'
import { official, type Query } from '../packages/git/contracts.ts'
import { CheckoutCache, RecentLookups, type Watch } from '../packages/git/cache.ts'
import { Ownership } from '../packages/git/ownership.ts'

async function folder(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'ov-git-unit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

const run = promisify(execFile)
function repository(cwd: string): Git {
  return async (_name, args, allowed = [0]) => {
    try {
      const { stdout, stderr } = await run('git', args, {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        env: {
          ...process.env,
          LC_ALL: 'C',
          GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
          GIT_AUTHOR_NAME: 'Test',
          GIT_COMMITTER_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'a@example.invalid',
          GIT_COMMITTER_EMAIL: 'a@example.invalid',
        },
      })
      return { stdout, stderr, exitCode: 0 }
    } catch (e) {
      const err = e as { code: number; stdout: string; stderr: string }
      if (!allowed.includes(err.code)) throw e
      return { exitCode: err.code, stdout: err.stdout, stderr: err.stderr }
    }
  }
}

test('real Git: empty index, literal pathspecs, preview, stale selection and history', async (t) => {
  const root = await folder(t)
  const git = repository(root)
  await git('init', ['init', '-b', 'main'])
  assert.equal((await metadata(git))?.branch, 'main')
  const path = '[a] 空格.md'
  await writeFile(join(root, path), 'hello')
  await writeFile(join(root, 'a 空格.md'), 'private')
  const before = await status(git)
  const cmd = (action: Query['action'], extra: Partial<Query> = {}) => ({
    sessionId: 'test',
    repo: 0,
    action,
    path,
    version: before.version,
    ...extra,
  })
  await assert.rejects(operate(git, cmd('stage', { path: '../outside' }), before), /invalid-path/)
  await operate(git, cmd('stage'), before)
  const staged = await status(git)
  assert.deepEqual(
    staged.changes.filter((c) => c.index === 'A').map((c) => c.path),
    [path],
  )
  const draft = await preview(git, 'model')
  assert.match(draft.patch, /\+hello/)
  assert.doesNotMatch(draft.patch, /private/)
  await assert.rejects(operate(git, cmd('commit', { text: 'oops' }), staged), /stale/)
  await operate(git, cmd('unstage', { version: staged.version }), staged)
  const apply = async (action: Query['action'], extra: Partial<Query> = {}) => {
    const latest = await status(git)
    return operate(git, cmd(action, { version: latest.version, ...extra }), latest)
  }
  await apply('stage')
  await apply('commit', { text: 'first' })
  await rename(join(root, path), join(root, 'next.md'))
  await git('add', ['add', '-A'])
  const after = await status(git)
  assert.equal(after.changes.find((c) => c.path === 'next.md')?.old, path)
  await apply('unstage', { path: 'next.md' })
  assert.equal((await history(git)).at(0)?.subject, 'first')
  await assert.rejects(apply('create', { text: '--detach' }), /invalid-branch/)
  await apply('create', { text: 'feature/one' })
  assert.equal((await metadata(git))?.branch, 'feature/one')
  await apply('switch', { text: 'main' })
  assert.equal((await metadata(git))?.branch, 'main')
})

test('linked worktrees share a common directory, not HEAD; pull and push use the tracked local remote', async (t) => {
  const top = await folder(t),
    git = repository(top)
  await git('init', ['init', '-b', 'main'])
  await git('commit', ['commit', '--allow-empty', '-m', 'base'])
  const remote = await folder(t)
  await git('init', ['init', '--bare', '-b', 'main', remote])
  await git('remote', ['remote', 'add', 'origin', remote])
  await git('push', ['push', '-u', 'origin', 'main'])
  const info = await metadata(git)
  assert.equal(info?.upstream, 'origin/main')
  const other = await folder(t)
  await git('worktree', ['worktree', 'add', '-b', 'other', other])
  const linked = await metadata(repository(other))
  assert.equal(info?.commonDir, linked?.commonDir)
  assert.notEqual(info?.gitDir, linked?.gitDir)
  await git('commit', ['commit', '--allow-empty', '-m', 'second'])
  for (const action of ['push', 'pull'] as const) {
    const snapshot = await status(git)
    await operate(git, { action, sessionId: 'a', repo: 0, version: snapshot.version }, snapshot)
  }
  assert.equal((await history(repository(remote)))[0]?.subject, 'second')
  await git('switch', ['switch', '--detach'])
  assert.equal((await metadata(git))?.branch, null)
})

test('concurrent views, idle and re-entry issue one pair of queries, a burst causes one refresh', async (t) => {
  const top = await folder(t),
    git = repository(top)
  await git('init', ['init', '-b', 'main'])
  await git('commit', ['commit', '--allow-empty', '-m', 'base'])
  const calls: string[] = []
  const watchers = new Map<string, Parameters<Watch>[1]>()
  const cache = new CheckoutCache(async (path, notify) => {
    watchers.set(path, notify)
    return async () => {
      watchers.delete(path)
    }
  })
  t.after(() => cache.dispose())
  const load = async () => {
    const info = await metadata(async (name, ...args) => {
      calls.push(name)
      return git(name, ...args)
    })
    return { ...info!, remotes: [] }
  }
  const a = {},
    b = {},
    ctrl = new AbortController()
  let refreshes = 0
  const refresh = () => {
    refreshes++
  }
  const read = (owner: object) => cache.read(top, load, ctrl.signal, owner, refresh)
  await Promise.all([read(a), read(b)])
  cache.release(b)
  for (let i = 0; i < 25; i++) await read(a)
  await pause(300)
  assert.deepEqual(calls, ['rev-parse', 'remote'])
  for (let i = 0; i < 50; i++) for (const notify of watchers.values()) notify()
  await pause(350)
  assert.equal(refreshes, 1)
  await Promise.all([read(a), read(b)])
  assert.equal(calls.length, 4)
  await cache.dispose()
  assert.equal(watchers.size, 0)
})

test('default takeover restores only an originally enabled provider on manual disable and survives restart', async (t) => {
  for (const initial of [false, true]) {
    const dir = await folder(t)
    let enabled = initial,
      live = false
    const manager = {
      async listBundles() {
        return [{ enabled, official: true }]
      },
      async setBundleEnabled(key: string, value: boolean) {
        assert.equal(key, official)
        assert.equal(live, false)
        enabled = value
        return { application: 'applied' }
      },
      async setPluginEnabled() {
        return { application: 'applied' }
      },
    }
    const runtime = {
      async prepare() {},
      occupied: () => enabled,
      async mount() {
        assert(!enabled)
        live = true
      },
      async stop() {
        live = false
      },
    }
    const instance = () => new Ownership(dir, manager, runtime, 'git', (e) => assert.fail(String(e)))
    const first = instance()
    await first.start()
    assert(live)
    await first.close()
    assert.equal(enabled, false)
    const second = instance()
    await second.start()
    await second.close()
    await second.disabled()
    assert.equal(enabled, initial)
  }
})

test('no HMR, failed deactivation, foreign instance and failed mount never produce duplicate providers', async (t) => {
  for (const mode of ['restart-required', 'failed', 'conflict', 'mount']) {
    let enabled = true,
      active = false
    const manager = {
      async listBundles() {
        return [{ enabled, official: true }]
      },
      async setBundleEnabled(_key: string, value: boolean) {
        if (mode !== 'failed') enabled = value
        return { application: mode === 'restart-required' || mode === 'failed' ? mode : 'applied' }
      },
      async setPluginEnabled() {
        return { application: 'applied' }
      },
    }
    const runtime = {
      async prepare() {},
      occupied: () => mode === 'conflict',
      async mount() {
        assert(!enabled)
        active = true
        throw Error('activation')
      },
      async stop() {
        active = false
      },
    }
    const owner = new Ownership(await folder(t), manager, runtime, 'git', () => {})
    await owner.start()
    assert.equal(owner.phase, mode === 'restart-required' ? 'restart' : mode === 'conflict' ? 'conflict' : 'error')
    assert(!active)
    if (mode === 'failed' || mode === 'mount') assert(enabled)
    await owner.close()
    await owner.disabled()
    assert(enabled)
  }
})

test('short remote lookup reuse isolates repositories and drops rejected or invalidated results', async () => {
  const recent = new RecentLookups<number>(10000)
  const stop = new AbortController()
  let calls = 0
  const read = (key: string) =>
    recent.read(
      key,
      stop.signal,
      async () => ++calls,
      () => true,
    )
  assert.equal(await read('github'), 1)
  assert.equal(await read('github'), 1)
  assert.equal(await read('gitlab'), 2)
  const pending = read('old')
  recent.clear()
  await pending
  assert.equal(await read('old'), 4)
  await assert.rejects(
    recent.read(
      'failed',
      stop.signal,
      async () => {
        throw Error('offline')
      },
      () => true,
    ),
    /offline/,
  )
  assert.equal(await read('failed'), 5)
  stop.abort()
  await assert.rejects(read('github'), { name: 'AbortError' })
})
