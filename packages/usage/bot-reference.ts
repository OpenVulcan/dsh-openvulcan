import { createHash } from 'node:crypto'

// Store only opaque correlations, never titles, prompts or paths.
// 仅保留关联标识，不写入标题、提示词和路径。
export function botReference(run?: string) {
  return run ? createHash('sha256').update(run).digest('hex').slice(0, 24) : undefined
}
