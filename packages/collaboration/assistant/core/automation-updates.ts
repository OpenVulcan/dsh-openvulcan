import { randomUUID } from 'node:crypto'
import type { State } from './state.ts'

export const automationKind = 'cobot-automation-updates'
const key = (owner: string) => 'cobotAutomationUpdates:' + owner
type Change = {
  revision: string
  id: string
  action: string
  type?: string
  timing?: object
  app?: string
  enabled?: boolean
}

// Persist receipts, never a second copy of a private title or instructions.
// Bound the backlog and let the model query the live, permission-filtered list.
export function queueAutomationUpdate(state: State, owner: string, change: Omit<Change, 'revision'>) {
  state.write(() => {
    const pending = state.get<Change[]>(key(owner), [])
    state.set(key(owner), [...pending.slice(-15), { ...change, revision: randomUUID() }])
  })
}

export function clearAutomationUpdates(state: State, owner: string) {
  state.set(key(owner), undefined)
}

export function pendingAutomationUpdates(state: State, owner: string) {
  const batch = state.get<Change[]>(key(owner), [])
  if (!batch.length) return
  const seen = new Set(batch.map(row => row.revision))
  return {
    changes: batch.map(({ revision, ...row }) => row),
    // An edit made while a request is running belongs to the next interaction.
    acknowledge() {
      state.write(() => {
        const remaining = state.get<Change[]>(key(owner), []).filter(row => !seen.has(row.revision))
        state.set(key(owner), remaining.length ? remaining : undefined)
      })
    },
  }
}
