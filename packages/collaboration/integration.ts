import { integrationReport } from './cobot/cobot-worktrees.ts'
import { execFile } from 'node:child_process'
import { isAbsolute, relative, sep } from 'node:path'
import { promisify } from 'node:util'
import { realpath } from 'node:fs/promises'
import { check, clean, field } from './board.ts'
import { limits, type Job, type Preview } from './contracts.ts'

const run = promisify(execFile)
export async function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)))
  const { stdout } = await run(
    'git',
    [
      '--no-optional-locks',
      '-C',
      cwd,
      '-c',
      'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'),
      '-c',
      'core.fsmonitor=false',
      ...args,
    ],
    {
      windowsHide: true,
      timeout: 15000,
      maxBuffer: 256 * 1024,
      env: { ...env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' },
    }
  )
  return stdout.trim()
}
export async function checkout(root: string) {
  check((await realpath(await git(root, 'rev-parse', '--show-toplevel'))) === (await realpath(root)), 'checkout')
  const base = await git(root, 'rev-parse', '--verify', 'HEAD')
  const branch = await git(root, 'symbolic-ref', 'HEAD')
  check(/^[0-9a-f]{40,64}$/.test(base) && branch.startsWith('refs/heads/'), 'checkout')
  return { base, rootBranch: branch }
}

// Only a reviewed fast-forward is allowed. A dirty or diverged checkout stays untouched.
// 仅允许已审核提交快进，目录有改动或历史分叉时交回用户。
export async function inspect(job: Job): Promise<Preview> {
  const tree = job.tree
  check(tree && !job.merged && ['review', 'done'].includes(job.status), 'changed')
  const common = (root: string) =>
    git(root, 'rev-parse', '--path-format=absolute', '--git-common-dir').then((p) => realpath(p))
  check((await common(job.root)) === (await common(tree.path)), 'checkout')
  const a = await checkout(job.root),
    b = await checkout(tree.path)
  check(
    a.rootBranch === tree.rootBranch &&
      b.rootBranch === 'refs/heads/' + tree.branch &&
      (await git(job.root, 'rev-parse', '--verify', b.rootBranch)) === b.base,
    'checkout'
  )
  const diff = ['diff', '--no-ext-diff', '--no-textconv', '--no-color']
  const summary = await git(job.root, ...diff, '--stat', tree.base, b.base, '--')
  // Git reports binary files with two dashes in --numstat, regardless of the user's locale.
  // --numstat 用两列短横线标识二进制文件，不受 Git 语言设置影响。
  const binary = (await git(job.root, ...diff, '--numstat', '-z', tree.base, b.base, '--'))
    .split('\0')
    .some((entry) => entry.startsWith('-\t-\t'))
  let patch: string | undefined
  try {
    patch = await git(job.root, ...diff, tree.base, b.base, '--')
  } catch {
    /* Never approve a partial preview. */
  }
  const status = ['status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=none']
  // DSH creates sibling worktrees inside some projects. Ignore only Git's registered nested paths.
  // 只排除 Git 登记的嵌套工作树，仍检查同级普通文件和主目录的已跟踪变更。
  const entries = (await git(job.root, 'worktree', 'list', '--porcelain', '-z')).split('\0')
  const ignore = ['--', '.']
  for (const row of entries) {
    if (!row.startsWith('worktree ')) continue
    const nested = relative(job.root, row.slice('worktree '.length))
    if (!nested || nested.startsWith('..' + sep) || nested === '..' || isAbsolute(nested)) continue
    const literal = ':(literal)' + nested.split(sep).join('/')
    if (!(await git(job.root, 'ls-files', '--', literal)))
      ignore.push(':(exclude,literal)' + nested.split(sep).join('/'))
  }
  const dirty = (await git(tree.path, ...status)) || (await git(job.root, ...status, ...ignore))
  if (job.combine) {
    check(job.heads?.length === job.combine.length, 'changed')
    for (const oid of job.heads) check((await git(tree.path, 'merge-base', oid, b.base)) === oid, 'diverged')
  }
  const report = job.combine ? integrationReport(job.result ?? '') : undefined
  const reason =
    report &&
    (report.verifiedHead !== b.base ||
      report.outcome !== 'passed' ||
      !job.actions?.some((a) => ['bash', 'pwsh', 'powershell', 'run_code'].includes(a)))
      ? 'untested'
      : dirty
        ? 'dirty'
        : a.base !== tree.base || (await git(job.root, 'merge-base', a.base, b.base)) !== a.base
          ? 'diverged'
          : a.base === b.base
            ? 'empty'
            : !patch || patch.length + b.base.length + 1 > limits.brief || binary
              ? 'large'
              : undefined
  return {
    head: b.base,
    summary: clean(summary, limits.brief),
    patch: patch ? clean(patch, limits.brief) : '',
    canMerge: !reason,
    reason,
  }
}
export async function integrate(job: Job, expected: string, allowed: () => boolean) {
  const view = await inspect(job)
  check(view.canMerge && view.head === expected && allowed(), 'changed')
  await git(job.root, 'merge', '--ff-only', '--no-edit', '--no-autostash', '--no-overwrite-ignore', expected)
  check((await checkout(job.root)).base === expected, 'changed')
}

export function repository(value: unknown) {
  const name = field(value, 150)
  check(/^[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*$/i.test(name))
  return name.toLowerCase()
}
export async function issues(repo: string, signal: AbortSignal, request = fetch) {
  const name = repository(repo)
  const res = await request('https://api.github.com/repos/' + name + '/issues?state=open&sort=updated&per_page=20', {
    headers: { Accept: 'application/vnd.github+json' },
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
  })
  check(res.ok, 'github')
  const rows = await res.json()
  check(Array.isArray(rows), 'github')
  return rows.slice(0, 20).flatMap((item) => {
    if (!Number.isSafeInteger(item?.number) || item.number <= 0 || typeof item.title !== 'string') return []
    const path = item.pull_request ? 'pull' : 'issues'
    return [
      {
        source: 'https://github.com/' + name + '/' + path + '/' + item.number,
        title: clean(name + ' #' + item.number + ' ' + item.title, 128),
      },
    ]
  })
}

// Assemble a candidate commit from approved, pinned heads. Only the new worktree is advanced.
// 在独立工作树组装已确认的提交，冲突时保留源分支和主目录原状。
export async function combine(job: Job, parts: Job[], current: () => void) {
  const tree = job.tree
  check(tree && parts.length >= 2 && parts.length === job.combine?.length, 'checkout')
  let head = tree.base
  const selected: string[] = []
  for (const part of parts) {
    current()
    check(
      part.tree &&
        part.status === 'done' &&
        part.workspace === job.workspace &&
        part.root === job.root &&
        part.tree.base === tree.base &&
        part.tree.branch !== tree.branch,
      'checkout'
    )
    const preview = await inspect(part)
    check(preview.canMerge && part.acceptedHead === preview.head && !selected.includes(preview.head), 'changed')
    selected.push(preview.head)
    if (head === tree.base) {
      head = preview.head
      continue
    }
    const merged = await git(job.root, 'merge-tree', '--write-tree', head, preview.head).catch(() => undefined)
    check(merged && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(merged), 'conflict')
    head = await git(
      job.root,
      '-c',
      'user.name=OpenVulcan',
      '-c',
      'user.email=local@openvulcan.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit-tree',
      merged,
      '-p',
      head,
      '-p',
      preview.head,
      '-m',
      'Combine approved assignments for verification'
    )
  }
  const destination = await checkout(tree.path)
  check(
    destination.base === tree.base &&
      destination.rootBranch === 'refs/heads/' + tree.branch &&
      (await realpath(tree.path)) !== (await realpath(job.root)) &&
      !(await git(tree.path, 'status', '--porcelain')),
    'checkout'
  )
  current()
  await git(tree.path, 'merge', '--ff-only', '--no-edit', '--no-autostash', '--no-overwrite-ignore', head)
  check((await checkout(tree.path)).base === head, 'changed')
  current()
  return selected
}
