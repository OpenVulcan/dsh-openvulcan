import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { mkdir, mkdtemp, writeFile, rm, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as pause } from 'node:timers/promises'
import { PathJournal, maxPaths, reconcileMs } from '../packages/git/paths.ts'
import { LineSummaries, NewFileCounts, expandRenames, renamePairs, lineTotals } from '../packages/git/summary.ts'
import { layoutGraph } from '../packages/git/graph-layout.ts'
import { Monitor } from '../packages/git/monitor.ts'
import { GitPreferences } from '../packages/git/preferences.ts'
import { syncDefaults, pageSize } from '../packages/git/contracts.ts'
import {
  WorktreeStatus,
  fetchUpstream,
  history,
  metadata,
  operate,
  preview,
  status,
  type Git,
} from '../packages/git/repository.ts'
import { official, type Query } from '../packages/git/contracts.ts'
import { RefreshGate, CheckoutCache, RecentLookups, type Watch } from '../packages/git/cache.ts'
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
  assert.deepEqual((await history(git, 0, false, true)).commits, [])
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
  assert.equal((await history(git)).commits.at(0)?.subject, 'first')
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
  assert.equal((await history(repository(remote))).commits[0]?.subject, 'second')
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

test('continuous writes are throttled, changes of interval apply to pending work, and the last batch is delivered', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 })
  t.mock.method(performance, 'now', () => Date.now())
  const fired: number[] = []
  let min = 10_000
  const gate = new RefreshGate(
    () => min,
    () => fired.push(Date.now()),
  )
  for (let i = 0; i < 220; i++) {
    gate.schedule()
    t.mock.timers.tick(100)
  }
  assert.equal(fired.length, 3)
  for (let i = 1; i < fired.length; i++) assert(fired[i]! - fired[i - 1]! >= min)
  t.mock.timers.tick(8000)
  assert.equal(fired.length, 3)
  min = 1000
  gate.adjust()
  t.mock.timers.tick(1000)
  assert.equal(fired.length, 4)
  gate.schedule()
  gate.cancel()
  t.mock.timers.tick(60000)
  assert.equal(fired.length, 4)
})

test('fetch only updates a tracking ref, leaving HEAD, work files, FETCH_HEAD and tags alone', async (t) => {
  const cwd = await folder(t),
    bare = await folder(t),
    git = repository(cwd)
  await git('init', ['init', '-b', 'main'])
  await git('init', ['init', '--bare', '-b', 'main', bare])
  await git('commit', ['commit', '--allow-empty', '-m', 'base'])
  await git('remote', ['remote', 'add', 'origin', bare])
  await git('push', ['push', '-u', 'origin', 'main'])
  const base = await metadata(git)
  const commit = (
    await git('commit-tree', ['commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'external'])
  ).stdout.trim()
  await git('push', ['push', bare, commit + ':refs/heads/main', commit + ':refs/tags/external'])
  await writeFile(join(cwd, 'local.txt'), 'local')
  await git('config', ['config', 'fetch.prune', 'true'])
  await git('config', ['config', 'fetch.pruneTags', 'true'])
  await git('tag', ['tag', 'local-only'])
  await fetchUpstream(git, 'main', 'origin/main')
  const after = await status(git)
  assert.equal(after.head, base?.head)
  assert.equal(after.behind, 1)
  assert.equal(after.changes[0]?.path, 'local.txt')
  assert.equal((await git('tag', ['tag'])).stdout.trim(), 'local-only')
  const { stat } = await import('node:fs/promises')
  await assert.rejects(stat(join(cwd, '.git', 'FETCH_HEAD')), { code: 'ENOENT' })
  await assert.rejects(fetchUpstream(git, 'main', 'origin/mismatch'), /unsafe-push/)
})

test('settings survive a profile restart, reject malformed intervals, and fail offline on corruption', async (t) => {
  const profile = await folder(t)
  const read = () => new GitPreferences(profile, () => {})
  const prefs = read()
  assert.deepEqual((await prefs.read()).options, syncDefaults)
  const custom = { refreshSeconds: 10, fetchMinutes: 15, autoFetch: false }
  await prefs.save(custom)
  for (const invalid of [
    { refreshSeconds: 0 },
    { refreshSeconds: 1.5 },
    { fetchMinutes: -1 },
    { fetchMinutes: 9999999 },
  ]) {
    await assert.rejects(prefs.save({ ...custom, ...invalid }), /invalid-interval/)
  }
  assert.deepEqual((await read().read()).options, custom)
  await writeFile(join(profile, 'openvulcan-git.json'), '{bad')
  const result = await read().read()
  assert.equal(result.invalid, true)
  assert.equal(result.options.autoFetch, false)
})

test('a shared worktree reuses reads, tracks missed revisions, and only fetches with a visible subscriber', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 })
  t.mock.method(performance, 'now', () => Date.now())
  const info = {
    root: 'test',
    gitDir: 'test/.git',
    commonDir: 'test/.git',
    branch: 'main',
    head: 'a'.repeat(40),
    upstream: 'origin/main',
    remote: '',
  }
  const options = { ...syncDefaults, fetchMinutes: 1 }
  const calls: string[] = []
  const runner: Git = async (name) => {
    calls.push(name)
    return {
      exitCode: 0,
      stderr: '',
      stdout: name === 'status' ? '# branch.oid ' + info.head + '\0# branch.head main\0' : '',
    }
  }
  const monitor = new Monitor(
    info,
    () => options,
    () => runner,
    async () => {
      calls.push('fetch')
    },
    () => {},
    () => () => {},
  )
  t.after(() => monitor.dispose())
  const controller = new AbortController()
  const initial = monitor.update.revision
  await Promise.all([
    monitor.status(),
    monitor.status(),
    monitor.branches(),
    monitor.branches(),
    monitor.history(0),
    monitor.history(0),
  ])
  assert.deepEqual(calls, ['status', 'for-each-ref', 'log'])
  const subscriber = () => monitor.wait(monitor.update.revision, controller.signal)
  const first = subscriber(),
    second = subscriber()
  for (let i = 0; i < 100; i++) monitor.change('files')
  t.mock.timers.tick(300)
  assert.deepEqual(await first, await second)
  assert.notEqual((await monitor.wait(initial, controller.signal)).revision.work, initial.work)
  await Promise.all([monitor.status(), monitor.branches(), monitor.history(0)])
  assert.deepEqual(calls, ['status', 'for-each-ref', 'log', 'status'])
  await monitor.history(0, true)
  await monitor.history(0)
  assert.equal(calls.filter((c) => c === 'log').length, 2)
  monitor.written('refs')
  await Promise.all([monitor.history(0), monitor.history(0)])
  assert.equal(calls.filter((c) => c === 'log').length, 3)
  const badgeOnly = monitor.wait(monitor.update.revision, controller.signal, false)
  t.mock.timers.tick(60000)
  await Promise.resolve()
  assert(!calls.includes('fetch'))
  monitor.written('files')
  await badgeOnly
  const waits = [subscriber(), subscriber()]
  t.mock.timers.tick(60000)
  await Promise.resolve()
  assert.equal(calls.filter((x) => x === 'fetch').length, 1)
  options.autoFetch = false
  monitor.configure()
  t.mock.timers.tick(120000)
  options.autoFetch = true
  monitor.configure()
  controller.abort()
  await Promise.all(waits)
  t.mock.timers.tick(120000)
  assert.equal(calls.filter((x) => x === 'fetch').length, 1)
})

test('slow checkouts survive idle expiry and combine invalidations into a single follow-up read', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100 })
  const info = {
    root: 'test',
    gitDir: 'test/.git',
    commonDir: 'test/.git',
    branch: 'main',
    head: 'a'.repeat(40),
    upstream: null,
    remote: '',
  }
  let resolve!: () => void
  const slow = new Promise<void>((done) => {
    resolve = done
  })
  let reads = 0,
    expired = 0
  const runner: Git = async () => {
    if (++reads === 1) await slow
    return { exitCode: 0, stderr: '', stdout: '# branch.oid ' + info.head + '\0# branch.head main\0' }
  }
  const monitor = new Monitor(
    info,
    () => syncDefaults,
    () => runner,
    async () => {},
    () => {
      expired++
    },
    () => () => {},
  )
  t.after(() => monitor.dispose())
  const read = () => monitor.during(() => monitor.status())
  const first = read()
  t.mock.timers.tick(15000)
  assert.equal(expired, 0)
  monitor.written('files')
  const next = read()
  monitor.written('index')
  const last = read()
  assert.equal(reads, 1)
  resolve()
  await Promise.all([first, next, last])
  assert.equal(reads, 2)
  t.mock.timers.tick(15000)
  assert.equal(expired, 1)
})

test('graph lanes cross a page boundary and meet at the shared ancestor', () => {
  const commits = [
    { id: 'merge', parents: ['main', 'side', 'third'] },
    { id: 'third', parents: ['fork'] },
    { id: 'side', parents: ['fork'] },
    { id: 'main', parents: ['fork'] },
    { id: 'fork', parents: [] },
    { id: 'other', parents: [] },
  ]
  const whole = layoutGraph(commits)
  const first = layoutGraph(commits.slice(0, 2))
  const second = layoutGraph(commits.slice(2), first.next)
  assert.deepEqual(first.next, ['main', 'side', 'fork'])
  assert.deepEqual([...first.rows, ...second.rows], whole.rows)
  assert.deepEqual(second.next, [])
  function row(id: string) {
    return whole.rows[commits.findIndex((c) => c.id === id)]!
  }
  assert.deepEqual(row('merge').outgoing, [0, 1, 2])
  assert.deepEqual(row('fork').incoming, [0, 1, 2])
  assert.deepEqual(row('side').through, [0, 2])
  assert.equal(row('other').lane, 0)
  assert.equal(row('other').incoming.length, 0)
})

test('graph distinguishes HEAD, similarly named refs, detached commits and remote-only tips', async (t) => {
  const git = repository(await folder(t))
  await git('init', ['init', '-b', 'main'])
  await git('commit', ['commit', '--allow-empty', '-m', 'initial'])
  const initial = (await status(git)).head
  async function commit(...parents: string[]) {
    return (
      await git('commit-tree', [
        'commit-tree',
        'HEAD^{tree}',
        ...parents.flatMap((p) => ['-p', p]),
        '-m',
        'merge ' + parents.length,
        '-m',
        '正文\n\nmultiple lines',
      ])
    ).stdout.trim()
  }
  const side = await commit(initial)
  const remote = await commit()
  const merge = await commit(initial, side)
  await git('branch', ['branch', 'feature/part,one', side])
  await git('tag', ['tag', '-a', 'feature/part,one', side, '-m', 'annotated'])
  await git('update-ref', ['update-ref', 'refs/remotes/origin/next', remote])
  await git('switch', ['switch', '--detach', merge])
  const all = (await history(git)).commits
  assert.equal(all.length, 4)
  const find = (id: string) => all.find((c) => c.id === id)!
  assert.deepEqual(find(merge).parents, [initial, side])
  assert.equal(find(merge).body, '正文\n\nmultiple lines')
  assert.equal(find(merge).email, 'a@example.invalid')
  for (const c of all) for (const parent of c.parents) assert(all.indexOf(c) < all.indexOf(find(parent)))
  assert.deepEqual(find(remote).refs, [{ kind: 'remote', name: 'origin/next' }])
  assert.deepEqual(
    find(side)
      .refs.map((r) => r.kind)
      .sort(),
    ['local', 'tag'],
  )
  assert(find(side).refs.every((r) => r.name === 'feature/part,one'))
  const current = await history(git, 0, true)
  assert(!current.commits.some((c) => c.id === remote))
  assert(current.commits.some((c) => c.id === merge))
  await assert.rejects(history(git, -1), /invalid-page/)
})

test('graph queries one page plus lookahead without a separate count', async (t) => {
  const root = await folder(t)
  const git = repository(root)
  await git('init', ['init', '-b', 'main'])
  const commits = Array.from(
    { length: pageSize },
    (_, i) =>
      'commit refs/heads/main\ncommitter Test <a@example.invalid> ' + (1700000000 + i) + ' +0000\ndata 1\nx\n\n',
  ).join('')
  execFileSync('git', ['fast-import', '--quiet'], { cwd: root, input: commits + 'done\n', windowsHide: true })
  assert.equal((await history(git)).next, undefined)
  await git('commit', ['commit', '--allow-empty', '-m', 'tip'])
  const calls: string[] = []
  const runner: Git = async (...args) => {
    calls.push(args[0])
    return git(...args)
  }
  const first = await history(runner)
  const second = await history(runner, pageSize)
  assert.deepEqual(calls, ['log', 'log'])
  assert.equal(first.commits.length, pageSize)
  assert(first.next)
  assert.equal(second.commits.length, 1)
  assert.equal(second.commits[0]?.id, first.next)
  assert.deepEqual(layoutGraph(first.commits).next, [first.next])
  assert.equal(second.next, undefined)
})

test('environment badge shares an in-flight measurement and serializes revisions', async () => {
  const summaries = new LineSummaries()
  const events: string[] = []
  const load = async () => {
    events.push('start')
    await pause(5)
    events.push('done')
    return { local: { base: 'HEAD', files: [] }, limited: false }
  }
  const first = summaries.read('a', load)
  assert.equal(first, summaries.read('a', load))
  const second = summaries.read('b', load)
  await Promise.all([first, second])
  assert.equal(second, summaries.read('b', load))
  assert.deepEqual(events, ['start', 'done', 'start', 'done'])
  await assert.rejects(
    summaries.read('c', async () => {
      throw Error('busy')
    }),
    /busy/,
  )
  assert.deepEqual(await summaries.read('c', load), await first)
})

test('new file summary counts text lines including the last, caches metadata, and limits large files', async (t) => {
  const root = await folder(t)
  const files = new NewFileCounts()
  const stop = new AbortController()
  let reads = 0
  const decode = (data: Uint8Array) => {
    reads++
    if (!data.includes(0)) return Buffer.from(data).toString('utf8')
  }
  const sample = ['hello.txt', '中文.md', 'empty', 'binary']
  const listing = [...sample, 'nested/', ''].join('\0')
  await Promise.all(['one\r\ntwo', '三\n', '', 'a\0b'].map((content, i) => writeFile(join(root, sample[i]!), content)))
  const first = await files.read(root, listing, decode, stop.signal)
  assert.equal(first.limited, false)
  assert.deepEqual(
    first.files.map((f) => [f.path, f.additions, f.deletions, f.binary]),
    [
      ['hello.txt', 2, 0, false],
      ['中文.md', 1, 0, false],
      ['empty', 0, 0, false],
      ['binary', 0, 0, true],
    ],
  )
  assert.deepEqual(await files.read(root, listing, decode, stop.signal), first)
  assert.equal(reads, 4)
  await writeFile(join(root, 'hello.txt'), 'one\ntwo\nthree\n')
  await writeFile(join(root, 'big'), Buffer.alloc(3 * 1024 * 1024))
  const changed = await files.read(root, listing + '../secret\0big\0', decode, stop.signal)
  assert(changed.limited)
  assert.equal(changed.files.length, 5)
  assert.equal(changed.files.find((f) => f.path === 'big')?.additions, 0)
  assert.equal(changed.files.find((f) => f.path === 'hello.txt')?.additions, 3)
  assert.equal(reads, 5)
  const removed = await files.read(root, '', decode, stop.signal, ['big', '../secret', 'binary'], changed)
  assert(!removed.limited)
  assert.deepEqual(
    removed.files.map((f) => f.path),
    ['hello.txt', '中文.md', 'empty'],
  )
  assert.equal(
    lineTotals({ local: { base: 'HEAD', files: [] }, limited: removed.limited, untracked: removed }).additions,
    4,
  )
  const largeListing = await files.read(root, 'hello.txt\0'.repeat(120), decode, stop.signal)
  assert(largeListing.limited)
  assert.equal(largeListing.files.length, 100)
  assert.equal(reads, 5)
  stop.abort()
  await assert.rejects(files.read(root, listing, decode, stop.signal), { name: 'AbortError' })
})

test('scoped status matches a fresh Git snapshot for edits, moves, untracked and reverted files', async (t) => {
  const root = await folder(t)
  const git = repository(root)
  const calls: string[][] = []
  const observe: Git = async (name, args, ...rest) => {
    calls.push(args)
    return git(name, args, ...rest)
  }
  await git('init', ['init', '-b', 'main'])
  const special = '[a] 空格.md',
    untouched = 'a 空格.md'
  for (const path of [special, untouched]) await writeFile(join(root, path), 'initial\n')
  await git('add', ['add', '.'])
  await git('commit', ['commit', '-m', 'test'])
  await writeFile(join(root, untouched), 'changed\n')
  const cache = new WorktreeStatus()
  await cache.read(observe)
  const check = async (...paths: string[]) => {
    const start = calls.length
    const result = await cache.read(observe, paths)
    assert.deepEqual(result, await status(git))
    assert.equal(calls.length, start + 1)
    assert.deepEqual(calls.at(-1)!.slice(-paths.length - 1), ['--', ...paths.map((p) => ':(literal)' + p)])
  }
  await writeFile(join(root, special), 'edit\n')
  await check(special)
  await writeFile(join(root, special), 'initial\n')
  await check(special)
  await rename(join(root, special), join(root, 'moved.md'))
  await check(special, 'moved.md')
  await rm(join(root, 'moved.md'))
  await check('moved.md')
  await git('add', ['add', '-A'])
  assert.deepEqual(await cache.read(observe), await status(git))
  assert(!calls.at(-1)!.includes('--'))
})

test('a child edit keeps the deleted tracked file after a file becomes a directory', async (t) => {
  const root = await folder(t)
  const git = repository(root)
  const file = join(root, 'config')
  await git('init', ['init', '-b', 'main'])
  await writeFile(file, 'original\n')
  await git('add', ['add', '.'])
  await git('commit', ['commit', '-m', 'file'])
  await rm(file)
  await mkdir(file)
  const cache = new WorktreeStatus()
  await cache.read(git)
  await writeFile(join(file, 'setting'), 'new\n')
  assert.deepEqual(await cache.read(git, ['config/setting']), await status(git))
})

test('journal retains missed revisions, limits stale cursors and expands rename pairs literally', () => {
  const changes = new PathJournal()
  changes.record(1, 'a')
  changes.record(2, 'b')
  changes.record(3, 'a')
  assert.deepEqual(changes.since(0, 3)?.sort(), ['a', 'b'])
  assert.deepEqual(changes.since(2, 3), ['a'])
  changes.record(4, 'docs/.gitignore')
  changes.record(4, 'ignored')
  changes.record(5, 'z')
  assert.equal(changes.since(3, 5), undefined)
  assert.deepEqual(changes.since(4, 5), ['z'])
  for (let i = 1; i <= maxPaths; i++) changes.record(i + 5, String(i))
  assert.equal(changes.since(4, maxPaths + 5), undefined)
  assert.deepEqual(changes.since(maxPaths + 4, maxPaths + 5), [String(maxPaths)])
  const moves = renamePairs('2\t1\t\0old/a\0新\t文件\0-\t-\tbinary\0')
  assert.deepEqual(expandRenames(['新\t文件'], moves), ['新\t文件', 'old/a'])
  assert.deepEqual(expandRenames(['b'], moves), ['b'])
  assert.deepEqual(
    lineTotals({
      local: { base: 'HEAD', files: [{ path: 'a', additions: 2, deletions: 1, binary: false }] },
      limited: false,
    }),
    { base: 'HEAD', count: 1, additions: 2, deletions: 1, limited: false },
  )
})

test('worktree coalesces directory timestamps, isolates pending paths and reconciles without a review event', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const info = {
    root: 'test',
    gitDir: 'test/.git',
    commonDir: 'test/.git',
    branch: 'main',
    head: 'a'.repeat(40),
    remote: '',
    upstream: null,
  }
  const calls: string[][] = []
  const runner: Git = async (_, args) => {
    calls.push(args)
    return { exitCode: 0, stderr: '', stdout: '# branch.oid ' + info.head + '\0# branch.head main\0' }
  }
  const monitor = new Monitor(
    info,
    () => syncDefaults,
    () => runner,
    async () => {},
    () => {},
    () => () => {},
  )
  t.after(() => monitor.dispose())
  await monitor.during(async () => {
    const start = monitor.update.revision
    await monitor.status()
    monitor.change('files', 'nested')
    monitor.written('files', 'nested/file')
    monitor.change('files', 'later')
    await monitor.status()
    assert.deepEqual(calls.at(-1)?.slice(-2), ['--', ':(literal)nested/file'])
    assert(monitor.unaffected(start, 'other'))
    assert(!monitor.unaffected(start, 'nested/file'))
    await monitor.summary('main', monitor.update.revision, async () => ({
      local: { base: 'HEAD', files: [] },
      limited: true,
      untracked: { files: [], skipped: [], overflow: true, limited: true },
    }))
    monitor.written('files', 'later')
    await monitor.summary('main', monitor.update.revision, async (_, __, ___, prior) => {
      assert.equal(prior, undefined, 'refresh the full listing after truncation')
      return { local: { base: 'HEAD', files: [] }, limited: false }
    })
    await monitor.status()
    assert.deepEqual(calls.at(-1)?.slice(-2), ['--', ':(literal)later'])
    const before = monitor.update.revision
    t.mock.timers.tick(reconcileMs)
    assert.equal(monitor.update.revision.work, before.work)
    assert.equal(monitor.update.revision.sweep, before.sweep + 1)
    assert.equal(calls.length, 3)
    await monitor.status()
    assert(!calls.at(-1)?.includes('--'))
    monitor.written('index')
    await monitor.status()
    assert(!calls.at(-1)?.includes('--'))
  })
})
