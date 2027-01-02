import { covers, literalPaths, touches } from './paths.ts'
import { createHash } from 'node:crypto'
import {
  commitLimit,
  pageSize,
  previewLimit,
  type Change,
  type GitRef,
  type HistoryPage,
  type Query,
} from './contracts.ts'

export type Git = (
  name: string,
  args: string[],
  allowed?: number[],
  overrides?: Record<string, string>,
) => Promise<{
  stdout: string
  stderr: string
  exitCode: number
}>
export type Metadata = {
  root: string
  gitDir: string
  commonDir: string
  branch: string | null
  head: string | null
  upstream: string | null
  remote: string
}
export const digest = (s: string) => createHash('sha256').update(s).digest('hex')
const line = (s: string) => s.replace(/\r?\n$/, '')
const hash = /^(?:[a-f\d]{40}|[a-f\d]{64})$/

// rev-parse writes the preceding fields even when the upstream is absent.
// 一次读取工作树、HEAD 和跟踪关系，无上游时仍保留完整的前置字段。
export async function metadata(git: Git): Promise<Metadata | undefined> {
  const result = await git(
    'rev-parse',
    [
      'rev-parse',
      '--path-format=absolute',
      '--show-toplevel',
      '--git-dir',
      '--git-common-dir',
      'HEAD',
      '--symbolic-full-name',
      'HEAD',
      '--abbrev-ref',
      '@{upstream}',
    ],
    [0, 128],
  )
  if (result.exitCode && /not a git repository|must be run in a work tree/i.test(result.stderr)) return
  const [root, gitDir, commonDir, oid, ref, tracking, ...rest] = line(result.stdout).split(/\r?\n/)
  if (!root || !gitDir || !commonDir || !oid || rest.length) throw Error('invalid-checkout')
  const unborn = oid === 'HEAD' && result.exitCode === 128
  if (!unborn && !hash.test(oid)) throw Error('invalid-checkout')
  const full = unborn ? line((await git('symbolic-ref', ['symbolic-ref', '--quiet', 'HEAD'])).stdout) : ref
  const branch = full?.startsWith('refs/heads/') ? full.slice(11) : null
  const remote = (await git('remote', ['remote', '-v'])).stdout
  return {
    root,
    gitDir,
    commonDir,
    branch,
    head: unborn ? null : oid,
    upstream: result.exitCode ? null : tracking || null,
    remote,
  }
}

type RecordRow = { change: Change; raw: string }
function readRows(data: string) {
  const rows = data.split('\0')
  const entries: RecordRow[] = []
  const headers: string[] = []
  let branch = '',
    head = '',
    upstream: string | undefined,
    ahead = 0,
    behind = 0
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    if (!row) continue
    if (row.startsWith('# ')) {
      headers.push(row)
      if (row.startsWith('# branch.oid ')) head = row.slice(13)
      if (row.startsWith('# branch.head ')) branch = row.slice(14)
      if (row.startsWith('# branch.upstream ')) upstream = row.slice(18)
      const counts = /^# branch\.ab \+(\d+) -(\d+)$/.exec(row)
      if (counts) {
        ahead = Number(counts[1])
        behind = Number(counts[2])
      }
      continue
    }
    if (row.startsWith('? ')) {
      entries.push({ change: { index: '.', work: '?', path: row.slice(2) }, raw: row })
      continue
    }
    const fields = row[0] === '1' ? 8 : row[0] === '2' ? 9 : row[0] === 'u' ? 10 : 0
    if (!fields) throw Error('invalid-status')
    const path = row.split(' ').slice(fields).join(' ')
    const old = row[0] === '2' ? rows[++i] : undefined
    if (!path || (row[0] === '2' && !old)) throw Error('invalid-status')
    entries.push({
      change: { index: row[2]!, work: row[3]!, path, ...(old && { old }) },
      raw: old ? row + '\0' + old : row,
    })
  }
  if (!branch || (!hash.test(head) && head !== '(initial)')) throw Error('invalid-status')
  return { branch, head, upstream, ahead, behind, entries, headers }
}
type Rows = ReturnType<typeof readRows>

function projectStatus({ entries, headers, ...info }: Rows) {
  // Compare full porcelain records, including index blob IDs, regardless of batch order.
  // 保留完整原始记录（含暂存区对象 ID），增量结果与写操作前的全量校验使用同一顺序。
  entries.sort((a, b) => (a.change.path < b.change.path ? -1 : a.change.path > b.change.path ? 1 : 0))
  const version = digest(JSON.stringify([headers, entries.map((row) => row.raw)]))
  return { ...info, changes: entries.map((row) => row.change), version }
}

export function parseStatus(data: string) {
  return projectStatus(readRows(data))
}

async function readStatus(git: Git, previous?: Rows, paths?: string[]) {
  const args = ['status', '--porcelain=v2', '--branch', '--untracked-files=all', '-z']
  if (
    previous &&
    paths?.length &&
    !previous.entries.some(({ change }) => change.old && (touches(paths, change.path) || touches(paths, change.old)))
  ) {
    const next = readRows((await git('status', [...args, '--', ...literalPaths(paths)])).stdout)
    if (next.head === previous.head && next.branch === previous.branch && !next.entries.some((r) => r.change.old)) {
      const keep = previous.entries.filter(({ change }) => !covers(paths, change.path))
      next.entries = [...keep, ...next.entries]
      return next
    }
  }
  return readRows((await git('status', args)).stdout)
}
export async function status(git: Git) {
  return projectStatus(await readStatus(git))
}

export class WorktreeStatus {
  private rows?: Rows
  async read(git: Git, paths?: string[]) {
    this.rows = await readStatus(git, this.rows, paths)
    return projectStatus(this.rows)
  }
}

// Full decorations distinguish a tag and a branch with the same short name.
// Git forbids spaces in refs, so a comma inside a name remains unambiguous.
// 完整引用可区分同名分支和标签。引用不含空格，仅以逗号加空格切分。
function decorations(value: string) {
  const result: GitRef[] = []
  for (const item of value.split(', ')) {
    const ref = item.replace(/^HEAD -> |^tag: /, '')
    if (ref.startsWith('refs/heads/')) result.push({ kind: 'local', name: ref.slice(11) })
    if (ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD')) result.push({ kind: 'remote', name: ref.slice(13) })
    if (ref.startsWith('refs/tags/')) result.push({ kind: 'tag', name: ref.slice(10) })
  }
  return result
}

export async function history(git: Git, offset = 0, headOnly = false, unborn = false): Promise<HistoryPage> {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000 || typeof headOnly !== 'boolean')
    throw Error('invalid-page')
  if (headOnly && unborn) return { commits: [] }
  // --date-order always emits children first. The look-ahead also guards
  // against continuing a page after its reference set has changed.
  // 按子提交优先的顺序读取，多取一条作为下一页首条的校验值。
  const { stdout } = await git('log', [
    'log',
    '--date-order',
    '--no-color',
    '--no-show-signature',
    '--no-patch',
    '--no-notes',
    '--decorate=full',
    '-z',
    '--skip=' + offset,
    '--max-count=' + (pageSize + 1),
    '--format=%H%x00%P%x00%an%x00%ae%x00%aI%x00%D%x00%s%x00%b',
    ...(headOnly ? [] : ['--branches', '--remotes', '--tags']),
    ...(unborn ? [] : ['HEAD']),
    '--',
  ])
  const fields = stdout.split('\0')
  if (fields.pop() !== '' || fields.length % 8 !== 0) throw Error('invalid-history')
  const page: HistoryPage = { commits: [] }
  for (let i = 0; i < fields.length; i += 8) {
    const id = fields[i]!
    const parents = fields[i + 1]!.split(' ').filter(Boolean)
    if (!hash.test(id) || parents.some((parent) => !hash.test(parent))) throw Error('invalid-history')
    if (page.commits.length === pageSize) {
      page.next = id
      break
    }
    const body = fields[i + 7]!.trimEnd()
    page.commits.push({
      id,
      parents,
      author: fields[i + 2]!,
      email: fields[i + 3]!,
      date: fields[i + 4]!,
      refs: decorations(fields[i + 5]!),
      subject: fields[i + 6]!,
      body: body.length > 4096 ? body.slice(0, 4096) + '…' : body,
    })
  }
  return page
}

export async function branches(git: Git) {
  const { stdout } = await git('for-each-ref', ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/'])
  return stdout.split(/\r?\n/).filter(Boolean)
}

const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=dirty']
async function tracking(git: Git, branch: string, upstream: string) {
  const ref = 'refs/heads/' + branch
  const format = '%(refname)%00%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)'
  const data = line((await git('for-each-ref', ['for-each-ref', '--format=' + format, ref])).stdout)
  const [name, short, remote, target, destination, ...more] = data.split('\0')
  if (
    more.length ||
    name !== ref ||
    short !== upstream ||
    !remote ||
    !target?.startsWith('refs/heads/') ||
    remote.startsWith('-') ||
    remote === '.' ||
    /[\s:]/.test(remote)
  )
    throw Error('unsafe-push')
  return { remote, target, ref, destination }
}
export const writes = new Set(['stage', 'unstage', 'commit', 'pull', 'push', 'switch', 'create'])
export async function operate(git: Git, q: Query, snapshot: Awaited<ReturnType<typeof status>>) {
  if (q.version !== snapshot.version) throw Error('stale')
  const change = snapshot.changes.find((row) => row.path === q.path)
  const paths = change?.old ? [change.old, change.path] : change ? [change.path] : []
  const text = q.text
  switch (q.action) {
    case 'stage':
    case 'unstage':
    case 'diff': {
      if (!change || paths.some((p) => p.includes('\ufffd'))) throw Error('invalid-path')
      const literal = literalPaths(paths)
      if (q.action === 'diff') {
        if (change.work === '?' && !q.index) throw Error('untracked')
        return (await git('diff', [...diff, ...(q.index ? ['--cached'] : []), '--', ...literal])).stdout
      }
      if (q.action === 'stage') {
        if (change.work === '.' || change.path.endsWith('/')) throw Error('invalid-path')
        await git('add', ['add', '--', literal.at(-1)!])
      } else {
        if (change.index === '.') throw Error('invalid-path')
        if (snapshot.head === '(initial)') await git('rm', ['rm', '--cached', '--', ...literal])
        else await git('restore', ['restore', '--staged', '--', ...literal])
      }
      break
    }
    case 'commit':
      if (
        typeof text !== 'string' ||
        !text.trim() ||
        text.length > commitLimit ||
        text.includes('\0') ||
        !snapshot.changes.some((row) => row.index !== '.')
      )
        throw Error('invalid-commit')
      await git('commit', ['commit', '-m', text.trim()])
      break
    case 'switch':
    case 'create':
      if (
        !text ||
        typeof text !== 'string' ||
        text.startsWith('-') ||
        text.startsWith('@{') ||
        /[\x00-\x20]/.test(text)
      )
        throw Error('invalid-branch')
      if (q.action === 'switch' && !(await branches(git)).includes(text)) throw Error('invalid-branch')
      if (q.action === 'create') await git('check-ref-format', ['check-ref-format', 'refs/heads/' + text])
      await git('switch', q.action === 'create' ? ['switch', '-c', text] : ['switch', '--no-guess', '--', text])
      break
    case 'pull':
    case 'push':
      if (!snapshot.upstream || snapshot.branch === '(detached)') throw Error('no-upstream')
      // Explicit destination and refspec prevent push.default, pushRemote or
      // remote.*.push from expanding a one-branch confirmation.
      // 只同步用户确认的上游分支，避免仓库配置额外推送其他分支。
      const { remote, ref, target } = await tracking(git, snapshot.branch, snapshot.upstream)
      if (q.action === 'pull')
        await git('pull', ['pull', '--ff-only', '--no-rebase', '--no-autostash', '--', remote, target])
      else
        await git('push', [
          '-c',
          'remote.' + remote + '.mirror=false',
          'push',
          '--no-follow-tags',
          '--',
          remote,
          ref + ':' + target,
        ])
      break
    default:
      throw Error('invalid-action')
  }
  return true
}

export async function preview(git: Git, model: string) {
  const { stdout } = await git('diff', [...diff, '--cached', '--'])
  if (!stdout.trim()) throw Error('nothing-staged')
  const patch = stdout.slice(0, previewLimit)
  return { patch, model, digest: digest(JSON.stringify([model, stdout])), truncated: stdout.length > patch.length }
}

// Limit the background fetch to the tracked remote branch. An arbitrary fetch
// refspec from .git/config must not change local heads, tags or FETCH_HEAD.
// 只更新当前上游跟踪引用，避免默认 refspec 改写本地分支、标签或 FETCH_HEAD。
export async function fetchUpstream(git: Git, branch: string, upstream: string) {
  const { remote, target, destination } = await tracking(git, branch, upstream)
  if (!destination?.startsWith('refs/remotes/' + remote + '/') || !/^[\w.-]+$/.test(remote)) throw Error('unsafe-fetch')
  await git(
    'fetch',
    [
      'fetch',
      '--quiet',
      '--no-auto-maintenance',
      '--no-write-fetch-head',
      '--no-recurse-submodules',
      '--no-tags',
      '--no-prune',
      '--no-prune-tags',
      '--refmap=',
      '--',
      remote,
      target + ':' + destination,
    ],
    [0],
    {
      'credential.interactive': 'false',
      'core.sshCommand': 'ssh -o BatchMode=yes',
      'protocol.allow': 'never',
      'protocol.https.allow': 'always',
      'protocol.ssh.allow': 'always',
      'protocol.http.allow': 'always',
      'protocol.file.allow': 'always',
      'fetch.writeCommitGraph': 'false',
    },
  )
}
