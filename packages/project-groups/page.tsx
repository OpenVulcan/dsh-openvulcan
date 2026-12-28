import { useMemo, useState } from 'react'
import { Glyph, GroupActions } from './controls.tsx'
import { sortKeys, useRowSorting } from './drag.ts'
import { itemKey, resolveLayout, rowsOf } from './layout.ts'
import { GroupChoice } from './preview.tsx'
import { groupName, type GroupProps, type Picker } from './store.ts'
import { useGroups, useProjects } from './use-groups.ts'

export function GroupsPage({ store, t, renderFactorySlot }: GroupProps & Picker) {
  const { writable, value } = useGroups(store)
  const projects = useProjects(store)
  const [selection, select] = useState<string[]>([])
  const [list, setList] = useState<HTMLDivElement | null>(null)
  const rows = useMemo(() => value ? rowsOf(value.projectGroupLayout, projects) : [], [value, projects])
  useRowSorting(list, rows, store, writable)
  if (!value) return null
  const checked = projects.filter(item => selection.includes(item.workspaceId)).map(item => item.workspaceId)
  const { groups } = resolveLayout(value.projectGroupLayout, projects)
  return <section data-ov-groups-page="">
    <GroupChoice store={store} t={t} selected={value.projectGrouping} writable={writable} />
    <div className="ov-pg-toolbar">
      <div><strong>{t('manage')}</strong><small>{t('sort')}</small></div>
      <div>
        {checked.length > 0 && <select disabled={!writable} value="" aria-label={t('move')} onChange={e => {
          void store.apply({ kind: 'move', to: e.target.value, projects: checked }).then(ok => { if (ok) select([]) })
        }}>
          <option value="" disabled>{t('move')} · {checked.length}</option>
          {groups.map(g => <option key={g.id} value={g.id}>{groupName(g, t)}</option>)}
        </select>}
        <button type="button" className="ov-pg-primary" disabled={!writable}
          onClick={() => { store.dialog({ kind: 'create', projects: checked }); select([]) }}>
          <Glyph icon="add" />{t('create')}{!!checked.length && ' · ' + checked.length}
        </button>
      </div>
    </div>
    <div ref={setList} data-ov-pg-list="manager" role="group" aria-label={t('select')}>
      {rows.map(row => {
        const key = itemKey(row)
        const title = row.kind === 'group' ? groupName(row.group, t)
          : row.project.title === 'default-workspace' ? store.defaultName() : row.project.title
        return <div key={key} data-pg-key={key} data-pg-kind={row.kind} role="group" aria-label={title}
          draggable={writable} tabIndex={writable ? 0 : undefined} aria-keyshortcuts={writable ? sortKeys : undefined}
          aria-description={writable ? t('sort') : undefined}>
          {row.kind === 'group' ? <>
            <strong>{title}</strong><small>{t('projects')} {row.count} · {t('sessions')} {row.sessions}</small>
          </> : <label>
            <input type="checkbox" checked={checked.includes(row.id)} disabled={!writable} aria-label={title}
              onChange={e => select(e.target.checked ? [...checked, row.id] : checked.filter(id => id !== row.id))} />
            <Glyph icon="folder" /><span title={title}>{title}</span><small title={row.project.path}>{row.project.path}</small>
          </label>}
          {row.kind === 'project' && <select aria-label={t('move')} value={row.group.id} disabled={!writable}
            onChange={e => void store.apply({ kind: 'move', projects: [row.id], to: e.target.value })}>
            {groups.map(g => <option key={g.id} value={g.id}>{groupName(g, t)}</option>)}
          </select>}
          <button className="ov-pg-pin" type="button" disabled={!writable} aria-pressed={row.pinned}
            title={t(row.pinned ? 'unpin' : 'pin')} aria-label={t(row.pinned ? 'unpin' : 'pin')}
            onClick={() => void store.apply({ kind: 'pin', key, pinned: !row.pinned })}><Glyph icon="pin" /></button>
          {row.kind === 'group' && writable && <GroupActions {...{ row, store, t, renderFactorySlot }} />}
        </div>
      })}
    </div>
  </section>
}
