import { useRef, useState } from 'react'
import { Menu, Modal, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { defaultId, groupKey, type Row } from './layout.ts'
import { groupName, validName, type GroupProps, type Picker } from './store.ts'
import { useGroups } from './use-groups.ts'

const paths = {
  add: 'M3 8h10M8 3v10',
  caret: 'M6 4l4 4-4 4',
  pin: 'm10 1 5 5-2 1-2 3-1 3-7-7 3-1 3-2zM6.5 9.5 2 14',
  folder: 'M1 4a1 1 0 0 1 1-1h4l2 2h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1Z',
  check: 'm3 8 3 3 7-7',
  more: 'M3 8h.2m4.7 0h.2m4.7 0h.2',
}
export function Glyph({ icon }: { icon: keyof typeof paths }) {
  return <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor"
    strokeWidth={icon === 'more' ? 2.3 : 1.4} strokeLinecap="round" strokeLinejoin="round"><path d={paths[icon]} /></svg>
}

export function GroupActions({ store, t, row, renderFactorySlot }: GroupProps & Picker & { row: Extract<Row, { kind: 'group' }> }) {
  const anchor = useRef<HTMLButtonElement>(null)
  // The workspace menu closes before DSH opens the directory picker. Keep its owner mounted.
  // DSH 会先关闭工作区菜单再打开目录选择器，需保留组件以接收选择结果。
  const [picker, pick] = useState<boolean>()
  const [open, menu] = useState(false)
  const { group, pinned } = row
  return <span className="ov-pg-actions">
    <button type="button" ref={anchor} title={t('add')} aria-label={t('add')} aria-expanded={!!picker}
      onClick={() => pick(!picker)}><Glyph icon="add" /></button>
    {picker !== undefined && renderFactorySlot('workspace.picker', {
      open: picker, anchorRef: anchor, onClose: () => pick(false),
      onPick: id => { pick(false); void store.apply({ kind: 'move', projects: [id], to: group.id }) },
    })}
    <Menu portal compact align="end" open={open} onClose={() => menu(false)}
      anchor={<button type="button" title={t('menu')} aria-label={t('menu')} aria-haspopup="menu" aria-expanded={open}
        onClick={() => menu(!open)}><Glyph icon="more" /></button>}
      items={[
        { id: 'create', label: t('create') },
        { id: 'pin', label: t(pinned ? 'unpin' : 'pin') },
        ...group.id === defaultId ? [] : [{ id: 'rename', label: t('rename') }, { id: 'delete', label: t('remove') }],
      ]}
      onSelect={id => {
        menu(false)
        if (id === 'create') store.dialog({ kind: 'create', after: group.id, projects: [] })
        if (id === 'pin') void store.apply({ kind: 'pin', key: groupKey(group.id), pinned: !pinned })
        if (id === 'rename' || id === 'delete') store.dialog({ kind: id, group })
      }} />
  </span>
}

export function ProjectDialogs(props: GroupProps) {
  const { store, t } = props
  const { dialog, failed } = useGroups(store)
  if (dialog) return <EditDialog {...props} dialog={dialog} />
  return failed ? <Toast text={t('failed')} onDone={store.dismiss} /> : null
}

function EditDialog({ store, t, dialog }: GroupProps & { dialog: NonNullable<ReturnType<typeof useGroups>['dialog']> }) {
  const { writable, failed } = useGroups(store)
  const [name, setName] = useState(dialog.kind === 'create' ? '' : dialog.group.name)
  const deleting = dialog.kind === 'delete'
  const close = () => store.dialog()
  const valid = writable && (deleting || validName(name))
  const submit = async () => {
    if (!valid) return
    const saved = dialog.kind === 'create'
      ? await store.apply({ ...dialog, name, id: 'g-' + crypto.getRandomValues(new Uint32Array(4)).join('-') })
      : await store.apply(dialog.kind === 'delete' ? { kind: 'delete', id: dialog.group.id }
        : { kind: 'rename', id: dialog.group.id, name })
    if (saved) close()
  }
  return <Modal open onClose={close} title={deleting ? t('remove') : t(dialog.kind === 'create' ? 'create' : 'rename')}
    closeLabel={t('cancel')}>
    <form className="ov-pg-dialog" onSubmit={e => { e.preventDefault(); void submit() }}>
      {deleting ? <><strong>{groupName(dialog.group, t)}</strong><p>{t('return')}</p></> :
        <input data-modal-autofocus="" aria-label={t('name')} placeholder={t('name')} value={name}
          onChange={e => setName(e.target.value)} />}
      {failed && <span role="alert">{t('failed')}</span>}
      <footer>
        <button type="button" onClick={close}>{t('cancel')}</button>
        <button className="ov-pg-primary" data-danger={deleting || undefined} type="submit" disabled={!valid}>
          {deleting ? t('remove') : t('save')}
        </button>
      </footer>
    </form>
  </Modal>
}
