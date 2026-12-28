import { useSyncExternalStore } from 'react'
import type { GroupStore } from './store.ts'

export function useGroups(store: GroupStore) {
  const form = useSyncExternalStore(store.watchConfig, store.config)
  const state = useSyncExternalStore(store.subscribe, store.snapshot)
  return { ...state, value: form.status === 'ready' ? form.value : undefined, writable: form.writable && !state.saving }
}

export function useProjects(store: GroupStore) {
  return useSyncExternalStore(store.watchProjects, store.projects)
}
