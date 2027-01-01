// Adapted from PersistentJZH/dsh-cobot 3.4.1 (MIT). See THIRD_PARTY_NOTICES.md.
type Worktree = { baseCommit: string; integration?: { requireTests: boolean } }
export function integrationBrief(tree: Worktree, remaining: string[], language: string) {
  const conflict = remaining.length
    ? 'A merge preview found conflicts. In this integration worktree only, merge ' +
      'these remaining commits in order, preserving their history: ' +
      remaining.join(', ') +
      '. Resolve straightforward conflicts locally. For ambiguous behavior, stop and report the decision needed. '
    : ''
  return (
    conflict +
    'Review the combined diff against ' +
    tree.baseCommit +
    ' in this checkout. ' +
    'Commit any conflict resolutions here. Do not push or modify any other checkout. ' +
    (tree.integration?.requireTests
      ? 'Tests are required for this assignment. '
      : 'Choose checks that fit the goal, changes and project requirements. ') +
    'Run applicable or required tests on the clean final commit. For line one use exactly one marker ' +
    '(replace <HEAD> with the full hash from git rev-parse HEAD). ' +
    'Use "COBOT_TEST passed <HEAD>" only for tests run here that passed on this commit. ' +
    (tree.integration?.requireTests
      ? ''
      : 'Use "COBOT_TEST reviewed <HEAD>" if review suffices and tests do not apply. Explain why and what you checked. ') +
    'Use "COBOT_TEST failed" if checks failed or "COBOT_TEST unknown" for blockers, unresolved conflicts or missing required checks. ' +
    'After the marker summarize evidence, commands run and gaps in ' +
    (language === 'zh' ? 'Chinese.' : 'English.')
  )
}

// This is the assignee's report, not independent proof of test execution.
// A successful report is useful only for the exact commit reviewed later.
export function integrationReport(text: string) {
  const [line, ...rest] = text.split(/\r?\n/)
  const match = /^COBOT_TEST (?:(passed|reviewed) ([0-9a-f]{40}|[0-9a-f]{64})|(failed|unknown))$/.exec(line!.trim())
  const outcome =
    match?.[1] === 'passed' || match?.[1] === 'reviewed' ? match[1] : match?.[3] === 'failed' ? 'failed' : 'unknown'
  return { outcome, verifiedHead: match?.[2], text: match ? rest.join('\n').trim() : text } as const
}
