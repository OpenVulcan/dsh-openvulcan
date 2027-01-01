import type { History } from './contracts.ts'

export type Lanes = (string | null)[]
export type GraphRow = {
  lane: number
  incoming: number[]
  outgoing: number[]
  through: number[]
}

// Each occupied column leads to a parent that has not been visited yet.
// Keep the first parent on the same line. Two children can lead to the
// same commit, so join their lines only when we reach that commit.
// 列中记录尚未出现的父提交。第一父提交沿用原列，多条线到达共同祖先时才汇合。
export function layoutGraph(
  commits: readonly Pick<History, 'id' | 'parents'>[],
  start: readonly (string | null)[] = [],
) {
  const lanes = [...start]
  let columns = lanes.length
  function allocate() {
    const free = lanes.indexOf(null)
    return free === -1 ? lanes.length : free
  }
  const rows: GraphRow[] = []
  for (const { id, parents } of commits) {
    const incoming: number[] = [],
      through: number[] = [],
      outgoing: number[] = []
    lanes.forEach((target, col) => {
      if (target === id) {
        incoming.push(col)
        lanes[col] = null
      } else if (target !== null) through.push(col)
    })
    const lane = incoming[0] ?? allocate()
    columns = Math.max(columns, lane + 1)
    for (const parent of parents) {
      const existing = lanes.indexOf(parent)
      const col = outgoing.length === 0 ? lane : existing >= 0 ? existing : allocate()
      lanes[col] = parent
      outgoing.push(col)
    }
    while (lanes.at(-1) === null) lanes.pop()
    columns = Math.max(columns, lanes.length)
    rows.push({ lane, incoming, outgoing, through })
  }
  return { rows, columns, next: lanes }
}
