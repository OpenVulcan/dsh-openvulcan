import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultId, dropAction, edit, groupKey, initialLayout, nameLimit, projectKey, resolveLayout, rowsOf, type Layout, type Project } from '../packages/project-groups/layout.ts'
import { groupLocales } from '../packages/project-groups/locales.ts'
import { GroupStore, type GroupForm } from '../packages/project-groups/store.ts'

const projects = ['a', 'b', 'c'].map(workspaceId => ({
  workspaceId, path: '/same-root', title: 'Shared name', sessionIds: [workspaceId + '-session'],
})) satisfies Project[]
const created = (): Layout => edit(initialLayout, projects, { kind: 'create', id: 'custom', name: '  My work ', projects: ['b'] })!

test('project groups use stable workspace IDs and leave the host list unchanged', () => {
  const layout = created()
  const items = projects.map(p => ({ ...p, title: 'Renamed', path: '/new-root' }))
  const custom = rowsOf(layout, items).find(row => row.id === 'custom')
  assert.equal(custom?.kind, 'group')
  assert.equal(custom.group.name, 'My work')
  assert.equal(custom.count, 1)
  assert.equal(custom.sessions, 1)
  assert.deepEqual(custom.group.projects, ['b'])
  assert.deepEqual(projects.map(p => p.workspaceId), ['a', 'b', 'c'])
  assert.deepEqual(initialLayout.groups.find(g => g.id === defaultId)?.projects, [])
})

test('deleting a project group restores members and clears only its own pin', () => {
  const layout = created()
  layout.pins = [groupKey('custom'), projectKey('b')]
  assert.equal(rowsOf(layout, projects).filter(r => r.id === 'b').length, 1)
  const deleted = edit(layout, projects, { kind: 'delete', id: 'custom' })!
  assert.deepEqual(deleted.pins, [projectKey('b')])
  assert.deepEqual(deleted.groups.find(g => g.id === defaultId)?.projects, ['a', 'c', 'b'])
  assert.equal(edit(layout, projects, { kind: 'delete', id: defaultId }), undefined)
  for (const name of ['', ' '.repeat(3), 'a'.repeat(nameLimit + 1)]) {
    assert.equal(edit(layout, projects, { kind: 'rename', id: 'custom', name }), undefined)
  }
})

test('partial workspace snapshots preserve hidden members, order, and pins after another edit', () => {
  const layout = created()
  layout.pins = [projectKey('a')]
  const visible = projects.filter(p => p.workspaceId !== 'a')
  assert(!rowsOf(layout, visible).some(r => r.id === 'a'))
  const edited = edit(layout, visible, { kind: 'move', projects: ['c'], to: 'custom', before: 'b' })!
  assert.deepEqual(edited.groups.find(g => g.id === 'custom')?.projects, ['c', 'b'])
  assert.equal(rowsOf(edited, projects).find(r => r.id === 'a')?.pinned, true)
  assert.equal(edit(layout, projects, { kind: 'move', projects: ['b'], to: 'missing' }), undefined)
  const fresh = resolveLayout(edited, [...projects, { workspaceId: 'd', path: '/new', title: 'new', sessionIds: [] }])
  assert.deepEqual(fresh.groups.find(g => g.id === defaultId)?.projects, ['a', 'd'])
})

test('a drop respects group boundaries, and the mixed pin order is independent', () => {
  const layout = created()
  const target = (id: string) => rowsOf(layout, projects).find(row => row.id === id)!
  const move = dropAction(target('c'), target('custom'), true)
  assert(move)
  const moved = edit(layout, projects, move)!
  assert.deepEqual(moved.groups.find(g => g.id === 'custom')?.projects, ['b', 'c'])
  const reordered = edit(layout, projects, dropAction(target(defaultId), target('custom'), false)!)!
  assert.deepEqual(reordered.groups.map(g => g.id), [defaultId, 'custom'])
  layout.pins = [projectKey('a'), groupKey('custom')]
  assert(!dropAction(target('a'), target(defaultId), true))
  const pinned = edit(layout, projects, dropAction(target('a'), target('custom'), true)!)!
  assert.deepEqual(pinned.pins, [groupKey('custom'), projectKey('a')])
  assert.deepEqual(pinned.groups, layout.groups)
})

test('each project group translation exposes all controls', () => {
  for (const locale of Object.values(groupLocales)) {
    assert.deepEqual(Object.keys(locale).sort(), Object.keys(groupLocales.en).sort())
  }
})

test('changing sidebar visibility never writes the group layout, even with a configured base', async () => {
  const layout = created()
  const value = { projectGrouping: true, projectGroupLayout: layout }
  const base = { projectGrouping: false }
  const mutations: Parameters<GroupForm['mutate']>[] = []
  const subscribe = () => () => {}
  const form: GroupForm = {
    getSnapshot: () => ({ status: 'ready', writable: true, value, base, revision: 17 }),
    subscribe,
    async mutate(...args) { mutations.push(args); return true },
  }
  const store = new GroupStore(form, { getSnapshot: () => ({ items: projects }), subscribe }, () => '')
  assert(await store.show(false))
  base.projectGrouping = true
  assert(await store.show(false))
  assert.deepEqual(mutations, [
    [[{ op: 'unset', path: ['projectGrouping'] }], 17],
    [[{ op: 'set', path: ['projectGrouping'], value: false }], 17],
  ])
  assert.deepEqual(value.projectGroupLayout, created())
})

test('a rejected edit keeps the last confirmed layout and the open dialog', async () => {
  const layout = created()
  const subscribe = () => () => {}
  const mutations: Parameters<GroupForm['mutate']>[] = []
  const store = new GroupStore({
    getSnapshot: () => ({ status: 'ready', writable: true, value: { projectGrouping: true, projectGroupLayout: layout }, revision: 3 }),
    subscribe,
    async mutate(...args) { mutations.push(args); return false },
  }, { getSnapshot: () => ({ items: projects }), subscribe }, () => '')
  const group = layout.groups.find(g => g.id === 'custom')!
  store.dialog({ kind: 'rename', group })
  assert.equal(await store.apply({ kind: 'rename', id: group.id, name: 'Other' }), false)
  assert.equal(mutations.length, 1)
  assert.equal(mutations[0]?.[1], 3)
  assert.deepEqual(mutations[0]?.[0].map(op => op.path), [['projectGroupLayout']])
  assert.equal(store.snapshot().dialog?.kind, 'rename')
  assert.equal(store.snapshot().failed, true)
  assert.equal(store.snapshot().saving, false)
  assert.deepEqual(layout, created())
})
