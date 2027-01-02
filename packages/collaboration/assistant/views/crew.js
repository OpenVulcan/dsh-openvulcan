import { consumeEscape, receiptLabel } from '../window-state.js'
import { ContextWindow } from './model-picker.js'

export function createCrew({ ctx, visitSession, visitSkills, React, h, t, date, Markdown, createReplyText, Problem, useView, useAction, useRoomRead, useDraft, discardDraft, call, avatars, createComposerMenus,
  openCrew, openCoBot, openHub, openWorkflows, createCrewForms, crewTargets, createMentions, hasFileMention, explain }) {
  const { useState, useRef, useLayoutEffect } = React
  const { reveal, ReplyText } = createReplyText({ React, h, Markdown })
  const Body = React.memo(Markdown)
  const label = (key, args) => t('crew.' + key, args)
  const normalize = value => value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
  const tagKey = value => normalize(value).replace(/^[#\s]+/u, '')
  const folded = new Set()
  const generation = ctx?.connection?.generation
  if (generation) ctx.effect(() => generation.subscribe(() => folded.clear()))
  async function request(action, params) {
    const result = await call('cobot', { op: 'crew', action, ...params })
    if (action === 'remove') { discardDraft(params.room); folded.delete(params.room) }
    return result
  }
  const enter = id => id === 'cobot' ? openCoBot() : openCrew('chat', id)
  const find = (bots, id) => bots.find(b => b.id === id)
  const AccessState = React.createContext(null)
  const shapes = {
    tree: 'M9 3h6v5H9Zm3 5v5M5 16v-3h14v3M2 16h6v5H2zm14 0h6v5h-6z',
    settings: 'M10 2h4l.6 2.7 2.3 1.4 2.7-.8 2 3.4-2.1 2v2.6l2.1 2-2 3.4-2.7-.8-2.3 1.4L14 22h-4l-.6-2.7-2.3-1.4-2.7.8-2-3.4 2.1-2v-2.6l-2.1-2 2-3.4 2.7.8 2.3-1.4ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0',
    controls: 'M3 7h3m4 0h11M3 17h11m4 0h3M10 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
    pause: 'M8 5v14M16 5v14', play: 'M6 4l13 8-13 8z',
    done: 'M4 12l5 5L20 6', down: 'M6 9l6 6 6-6',
    back: 'M15 5l-7 7 7 7', right: 'M9 6l6 6-6 6', close: 'M6 6l12 12M6 18 18 6',
    plus: 'M5 12h14M12 5v14', up: 'M12 20V4m-7 7 7-7 7 7', stop: 'M6 6h12v12H6z',
    running: 'M21 12a9 9 0 1 1-9-9',
    search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0ZM15 15l6 6',
    pin: 'M12 17v5M6 17h12v-1c0-2-3-3-3-5V5l2-2H7l2 2v6c0 2-3 3-3 5z',
    at: 'M16 8v5a2.5 2.5 0 0 0 5 0v-1a9 9 0 1 0-4.5 7.8M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
    file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4',
    enter: 'M20 5v10H4m5-5-5 5 5 5',
    image: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM3 17l4-4 4 4 6-7 4 5M11 8a2 2 0 1 0-4 0 2 2 0 0 0 4 0Z',
    reply: 'M9 5 3 11l6 6v-4c6 0 9 1 12 6 0-7-3-10-12-10Z',
    tasks: 'M9 5H5a2 2 0 00-2 2v12a2 2 0 002 2h14a2 2 0 002-2V7a2 2 0 00-2-2h-4M9 3h6v5H9zM8 14l3 3 5-6',
    list: 'm3 6 1.5 1.5 3-3M11 6h10m-18 6 1.5 1.5 3-3M11 12h10m-18 6 1.5 1.5 3-3M11 18h10',
    terminal: 'm4 5 7 7-7 7m9-1h8',
    clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
    apps: 'M8 7V3m8 4V3M5 7h14M7 7v5a5 5 0 0 0 10 0V7m-5 10v4',
    skills: 'M10 4q0 8 8 8-8 0-8 8 0-8-8-8 8 0 8-8ZM19 2v6m-3-3h6',
    folder: 'M3 6q0-2 2-2h5l3 3h6q2 0 2 2v9q0 2-2 2H5q-2 0-2-2z',
    memory: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
    pane: 'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2M15 4v16',
    branch: 'M6 3v12m0 0a3 3 0 1 0 0 6 3 3 0 1 0 0-6Zm12-6a3 3 0 1 0 0-6 3 3 0 1 0 0 6ZM6 15c8 0 12-1 12-6',
    edit: 'M4 20l4-1L21 6l-3-3L5 16zM15 6l3 3', forward: 'M3 19q1-13 10-11V3l8 8-8 8v-5q-7-1-10 5Z',
    trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    bot: 'M12 3v4M5 7h14q2 0 2 2v9q0 2-2 2H5q-2 0-2-2V9q0-2 2-2M8 12v3M16 12v3',
    group: 'M9 12a4 4 0 100-8 4 4 0 000 8M2 21v-2q0-4 7-4t7 4v2M16 4q6 3 0 7M18 15q4 0 4 5',
  }
  function icon(name, size = 17) {
    const svg = { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true }
    if (name === 'feishu') return h('svg', svg,
      h('path', { fill: '#16c69e', d: 'M3 4c3.2 8 9 10 16 7-7 7-17 2-16-7Z' }),
      h('path', { fill: '#3077f0', d: 'M1 8c4.4 7.4 11.8 9.1 18 3.4l-6 7Q11 21 8 20L1 17Z' }),
      h('path', { fill: '#12b7ea', d: 'M9 12 17 3q1-1.4 3 .2l3 3-2 .3Q18 7 17 9l-3 4Z' }))
    if (name === 'github') return h('svg', { ...svg, fill: 'currentColor' }, h('path', { d: 'M12 .5a11.8 11.8 0 0 0-3.74 23c.6.1.81-.26.81-.57v-2.2c-3.3.74-4-1.39-4-1.39-.54-1.36-1.31-1.72-1.31-1.72-1.08-.74.08-.72.08-.72 1.19.08 1.82 1.22 1.82 1.22 1.06 1.8 2.78 1.28 3.46.98.11-.76.42-1.29.76-1.59-2.64-.3-5.41-1.31-5.41-5.86 0-1.29.46-2.35 1.22-3.18-.12-.3-.53-1.51.12-3.15 0 0 1-.32 3.26 1.21a11.5 11.5 0 0 1 5.94 0c2.26-1.53 3.26-1.21 3.26-1.21.65 1.64.24 2.85.12 3.15.76.83 1.22 1.89 1.22 3.18 0 4.56-2.78 5.56-5.42 5.86.42.36.8 1.1.8 2.21v3.21c0 .31.22.67.82.56A11.8 11.8 0 0 0 12 .5Z' }))
    return h('svg', { ...svg, fill: 'none', stroke: 'currentColor',
      strokeWidth: name === 'more' ? 2.8 : 1.75, strokeLinecap: 'round', strokeLinejoin: 'round' },
      h('path', { d: shapes[name] }))
  }
  function tool(action, glyph, title, onClick, props) {
    return h('button', { type: 'button', 'data-memory': 'crew-' + action, className: 'ov-bot-crew-tool',
      title, 'aria-label': title, onClick, ...props }, icon(glyph))
  }

  function Face({ bot, group, bots, size = 32 }) {
    const src = avatars.useSource(bot?.id, bot?.avatar)
    const props = { 'aria-hidden': true, style: { width: size, height: size } }
    if (group) return h('span', { ...props, className: 'ov-bot-crew-cluster' },
      group.members.slice(0, 4).map(id => h(Face, { key: id, size: Math.floor(size * .45), bot: find(bots, id) })))
    return h('img', { ...props, className: 'ov-bot-crew-face', 'data-cutout': avatars.isCutout(src), src, alt: '', draggable: false })
  }

  const { Modal, Dialog, Access, Editor, BotNote, RemoveBots, CleanupDialog } = createCrewForms({ RoomMemory, React, h, t, label, Face, Problem, useView, useAction, request, enter,
    openHub, openCoBot, openCrew, tool, icon, MainWorkspaces, date, explain,
    openVulcanSkills: visitSkills,
    notify: text => ctx?.get?.('contextMenus')?.notify(text),
    avatars, portraitIds: avatars.portraitIds })
  function ActionMenu({ title, menuLabel = title, glyph, control, items, choose, room }) {
    const id = React.useId()
    const trigger = useRef(null)
    const menu = useRef(null)
    const [expanded, expand] = useState(false)
    function dismiss() {
      menu.current.hidePopover()
      trigger.current.focus({ preventScroll: true })
    }
    function move(event) {
      const node = menu.current
      const open = node.matches(':popover-open')
      const key = event.key
      if (open && key === 'Tab' && node.contains(event.target)) return dismiss()
      if (!['ArrowUp', 'ArrowDown'].includes(key) && !(open && ['Home', 'End', 'Escape'].includes(key))) return
      event.preventDefault()
      event.stopPropagation()
      if (key === 'Escape') return dismiss()
      if (!open) trigger.current.click()
      const entries = [...node.children]
      const index = entries.indexOf(event.target)
      const next = key === 'Home' ? 0 : key === 'End' ? entries.length - 1 :
        key === 'ArrowDown' ? (index + 1) % entries.length : index <= 0 ? entries.length - 1 : index - 1
      entries[next].focus()
    }
    return h(React.Fragment, null,
      h('button', { type: 'button', ref: trigger, 'data-memory': control, 'data-room': room,
        className: room ? 'ov-bot-launch-actions' : undefined, title, 'aria-label': title,
        'aria-haspopup': 'menu', 'aria-expanded': expanded, 'aria-controls': id, popoverTarget: id, onKeyDown: move }, icon(glyph, 18)),
      h('div', { id, ref: menu, role: 'menu', popover: 'auto', className: 'ov-bot-crew-create-menu',
        'aria-label': menuLabel, onKeyDown: move,
        onToggle: e => {
          const node = e.currentTarget
          const open = node.matches(':popover-open')
          expand(open)
          if (open && !node.contains(document.activeElement)) node.firstElementChild.focus()
        },
        onBlur: e => {
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.relatedTarget !== trigger.current)
            e.currentTarget.hidePopover()
        } },
        items.map(({ key, glyph, text, blocked, dialog = true }) => h('button', { key, type: 'button', role: 'menuitem', tabIndex: -1,
          'data-memory': 'crew-' + key, 'aria-haspopup': dialog ? 'dialog' : undefined,
          'aria-disabled': !!blocked || undefined, 'aria-description': blocked || undefined,
          className: key === 'row-remove' ? 'ov-bot-crew-danger' : undefined, onClick: () => {
            if (blocked) return
            dismiss()
            choose(key)
          } }, icon(glyph, 17), h('span', null, text, blocked && h('small', { 'aria-hidden': true }, blocked))))))
  }
  function CreateMenu({ choose }) {
    return h(ActionMenu, { title: label('newbot') + ' / ' + label('newgroup'), menuLabel: label('start'),
      glyph: 'plus', control: 'crew-start', choose, items: [
        { key: 'newbot', glyph: 'bot', text: label('newbot') }, { key: 'newgroup', glyph: 'group', text: label('newgroup') },
      ] })
  }
  function BotMenu({ bot, blocked, choose, cleanup }) {
    return h(ActionMenu, { title: label('rowActions', { name: bot.name }), glyph: 'more', control: 'crew-room-actions',
      room: bot.id, choose: key => choose(key, bot.id), items: [
        { key: 'row-settings', glyph: 'settings', text: label('rowSettings'), dialog: bot.id !== 'cobot' },
        ...(cleanup ? [{ key: 'row-cleanup', glyph: 'clock', text: label('cleanup') }] : []),
        { key: 'row-remove', glyph: 'trash', text: label('rowRemove'), blocked },
      ] })
  }
  // Only the sidebar lacks the full member list and workspace choices.
  function CreateDialog({ kind, include, close, created }) {
    const { data, error } = useView('cobot', { op: 'crew', action: 'list' }, 5000)
    return h(Dialog, { modal: { kind, include }, data, error, close, created })
  }
  function BotSelection({ bots, renderRooms, tag, close, created, removed, removing }) {
    const [ids, select] = useState(() => new Set())
    const [modal, open] = useState()
    // Keep checks on identities, not positions: live replies reorder the sidebar.
    const selected = bots.filter(bot => ids.has(bot.room))
    const count = selected.length
    const all = count > 0 && count === bots.length
    const selectAll = label(all ? 'clearSelection' : 'selectAll')
    const scope = tag && label('selectTag', { tag })
    const members = label('chooseMembers', { count })
    function toggle(id, checked) {
      select(previous => {
        const next = new Set(previous)
        if (checked) next.add(id)
        else next.delete(id)
        return next
      })
    }
    function escape(event) {
      if (event.key !== 'Escape' || modal) return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    function pick(room, name, description) {
      return h('input', { type: 'checkbox', className: 'ov-bot-bot-check', 'data-memory': 'crew-select-bot', value: room,
        'aria-label': name, 'aria-description': description, checked: ids.has(room), onChange: event => toggle(room, event.target.checked) })
    }
    return h('section', { className: 'ov-bot ov-bot-bot-selection', 'aria-label': label('selectBots'), onKeyDown: escape },
      h('div', { className: 'ov-bot-launch-label' },
        h('label', { title: scope ? selectAll + ' · ' + scope : selectAll },
          h('input', { type: 'checkbox', className: 'ov-bot-bot-check', 'data-memory': 'crew-select-all', autoFocus: true,
            'aria-label': selectAll, 'aria-description': scope, checked: all, disabled: !bots.length,
            ref: node => { if (node) node.indeterminate = count > 0 && !all },
            onChange: () => select(new Set(all ? [] : bots.map(bot => bot.room))) }),
          h('span', { role: 'status' }, label('selectedBots', { count }))),
        tool('select-group', 'group', label('newgroup'), () => open({ kind: 'newgroup', include: selected.map(bot => bot.room) }),
          { 'aria-haspopup': 'dialog', title: label('newgroup') + ' · ' + members, 'aria-description': members, disabled: count < 2 || count > 6 }),
        tool('select-remove', 'trash', label('rowRemove'), () => open({ kind: 'remove', targets: selected }),
          { 'aria-haspopup': 'dialog', disabled: !count }),
        tool('select-cancel', 'close', t('cancel'), close)),
      renderRooms(pick),
      (!bots.length || count > 6) && h('small', { role: 'status' }, !bots.length ? label('empty') : members),
      modal?.kind === 'newgroup' && h(CreateDialog, { ...modal, close: () => open(), created }),
      modal?.kind === 'remove' && h(RemoveBots, { targets: modal.targets, bots, start: () => removing(true), done: close,
        close() { removing(false); open() },
        removed(id) { toggle(id, false); removed(id) } }))
  }
  function Top({ title, back = () => openCrew('list'), children }) {
    return h('header', { className: 'ov-bot-crew-head' }, tool('back', 'back', t('back'), back),
      h('h2', { dir: 'auto' }, title), children)
  }
  const reviewHint = reason => t('worktree.' + (reason === 'wrongBranch' ? 'state.wrongBranch' : reason))
  function taskPreview({ taskState, attentionCount, reviewReason } = {}) {
    if (!taskState || attentionCount > 1) return attentionCount && t('center.attentionCount', { count: attentionCount })
    if (taskState === 'blocked' && reviewReason) return label('task.blocked') + ' · ' + reviewHint(reviewReason)
    return taskState === 'running' ? t('running') : label('task.' + taskState)
  }
  function roomFilter(query) {
    const keyword = normalize(query)
    const tag = tagKey(query)
    return row => !keyword || row.tags?.some(value => tagKey(value).includes(tag)) ||
      (!keyword.startsWith('#') && normalize(row.name + ' ' + (row.role || row.goal || '')).includes(keyword))
  }
  function Directory({ data }) {
    const [creating, create] = useState()
    const [query, search] = useState('')
    const { bots, groups, readOnly } = data
    const recent = new Map(data.recent?.map(m => [m.room, m]))
    const matches = roomFilter(query)
    function section(group, rooms, title, page) {
      const list = rooms.filter(matches)
      if (!list.length && query.trim()) return null
      return h('section', null,
        h('div', { className: 'ov-bot-crew-line' }, h('h3', null, label(title)),
          !readOnly && tool(page, 'plus', label(page), () => create(page), { 'aria-haspopup': 'dialog' })),
        list.map(room => {
          const latest = recent.get(room.id)
          const tags = room.tags?.map(value => '#' + value).join('  ')
          return h('button', { key: room.id, type: 'button', 'data-memory': 'crew-room', 'data-room': room.id,
            className: 'ov-bot-crew-item', onClick: () => enter(room.id) },
            h(Face, { group: group && room, bot: group ? null : room, bots, size: 40 }),
            h('span', { className: 'ov-bot-crew-grow' },
              h('span', { className: 'ov-bot-crew-room-name' }, h('span', { dir: 'auto' }, room.name),
                tags && h('small', { title: tags, dir: 'auto' }, tags)),
              h('small', { dir: 'auto', 'data-attention': !!latest?.attentionCount || undefined },
                taskPreview(latest) || latest?.text ||
                (latest?.imageCount ? '[' + label('image') + ']' : group ? room.goal || label('count', { count: room.members.length })
                : room.id === 'cobot' ? label('primary') : room.role || room.instructions))),
            !!latest?.at && h('time', { title: date(latest.at) }, shortDate(latest.at)), icon('right', 15))
        }),
        !list.length && h('small', null, label('emptyGroup')))
    }
    const rooms = [section(false, bots, 'bots', 'newbot'), section(true, groups, 'groups', 'newgroup')]
    return h(React.Fragment, null,
      h(Top, { title: label('list'), back: () => openCoBot() },
        !readOnly && tool('cleanup', 'clock', label('cleanup'), () => create('cleanup'), { 'aria-haspopup': 'dialog' }),
        tool('library', 'memory', label('library'), () => openHub('manage'))),
      h('div', { className: 'ov-bot-crew-body' },
        h('input', { type: 'search', 'aria-label': label('search'), placeholder: label('search'),
          value: query, onChange: e => search(e.target.value) }),
        rooms[0], rooms[1], !rooms.some(Boolean) && h('small', null, label('empty')),
        readOnly && h('small', null, t('error.read_only'))),
      creating === 'cleanup' ? h(CleanupDialog, { close: () => create(), readOnly }) :
        creating && h(Dialog, { modal: { kind: creating }, data, close: () => create() }))
  }
  function shortDate(at) {
    const date = new Date(at)
    return date.toDateString() === new Date().toDateString()
      ? date.toLocaleTimeString(t('language'), { hour: '2-digit', minute: '2-digit' })
      : date.toLocaleDateString(t('language'), { month: 'short', day: 'numeric' })
  }

  function ProfileText({ text, kind }) {
    const ref = useRef(null)
    const [expanded, expand] = useState(false)
    const [clipped, clip] = useState(false)
    useLayoutEffect(() => {
      const node = ref.current
      if (!node || expanded) return
      function measure() { clip(node.scrollHeight > node.clientHeight + 1) }
      measure()
      const observer = new ResizeObserver(measure)
      observer.observe(node)
      return () => observer.disconnect()
    }, [text, expanded])
    if (!text) return null
    return h(React.Fragment, null,
      h('p', { className: 'ov-bot-profile-text', ref, dir: 'auto', 'data-collapsed': !expanded || undefined }, text),
      (clipped || expanded) && h('button', { type: 'button', className: 'ov-bot-profile-more',
        'data-memory': 'crew-more-' + kind, 'aria-expanded': expanded, onClick: () => expand(!expanded) },
        label(expanded ? 'showLess' : 'showMore'), icon('right', 13)))
  }

  function ProfileList({ items, kind, render }) {
    const [expanded, expand] = useState(false)
    return h(React.Fragment, null,
      h('ul', null, (expanded ? items : items.slice(0, 3)).map(item => h('li', { key: item.id }, render(item)))),
      items.length > 3 && h('button', { type: 'button', className: 'ov-bot-profile-more',
        'data-memory': 'crew-more-' + kind, 'aria-expanded': expanded, onClick: () => expand(!expanded) },
        expanded ? label('showLess') : label('moreItems', { count: items.length - 3 }), icon('right', 13)))
  }

  function RoomMemory({ room, value, readOnly }) {
    const { run, busy, error } = useAction('cobot')
    const title = label('autoMemory')
    const issue = error || (value.error && { code: value.error })
    return h(React.Fragment, null,
      h('label', { className: 'ov-bot-switch-row', title: label('autoMemoryHint') },
        h('span', null, title),
        h('input', { type: 'checkbox', role: 'switch', 'aria-label': title, 'data-memory': 'crew-autoMemory',
          name: 'autoMemory', checked: value.enabled, disabled: busy || readOnly,
          onChange: e => run('cobot', { op: 'crew', action: 'autoMemory', room, enabled: e.target.checked }) })),
      value.enabled && value.paused ? h('small', null, label('autoMemoryPaused')) :
        value.running ? h('small', { role: 'status' }, label('autoMemoryBusy')) :
          issue && h('small', { role: 'alert' }, explain(issue)))
  }

  // Keep the editors mounted while folded so drafts survive navigation within this bot.
  function Section({ id, icon: glyph, title, summary, children, onExpand }) {
    const { open, toggle, visible } = React.useContext(AccessState)
    const expanded = !!open[id]
    const region = React.useId()
    const item = useRef(null)
    const reveal = useRef(false)
    useLayoutEffect(() => { onExpand?.(visible && expanded) }, [visible, expanded, onExpand])
    useLayoutEffect(() => {
      if (expanded && reveal.current) item.current?.scrollIntoView({ block: 'nearest' })
      reveal.current = false
    }, [expanded])
    return h('div', { className: 'ov-bot-crew-capability', 'data-id': id, ref: item },
      h('button', { type: 'button', className: 'ov-bot-capability-toggle', 'data-memory': 'crew-' + id,
        'aria-expanded': expanded, 'aria-controls': region, onClick: () => { reveal.current = !expanded; toggle(id) } },
        icon(glyph), h('span', null, title),
        h('small', { dir: 'auto' }, typeof summary === 'function' ? summary(expanded) : summary), icon('down', 15)),
      h('div', { className: 'ov-bot-capability-body', hidden: !expanded, id: region }, children))
  }

  function executionLink(room) {
    const group = !!room.members
    return h('button', { type:'button', 'data-memory':'crew-execution',
      onClick: () => openWorkflows(room.id, group) }, icon('controls', 16), label(group ? 'orchestrate' : 'execution'))
  }

  function Watch({ room, readOnly, summary = false }) {
    const { data, error } = useView('cobot', { op: 'crew', action: 'watch', room }, 4000)
    const { busy, error: failed, run } = useAction('cobot')
    const projects = data?.projects ?? []
    const change = (g, action, args) => run('cobot', { op: 'crew', action, room, workspace: g.id, path: g.path, ...args })
    const toggle = (g, action, title, checked, locked) => h('label', { className: 'ov-bot-switch-row' },
      h('span', null, label(title)),
      h('input', { type: 'checkbox', role: 'switch', checked, disabled: readOnly || busy || locked,
        'data-memory': action, onChange: e => change(g, action, { enabled: e.target.checked }) }))
    const rows = projects.flatMap(g => g.rows.map(r => ({ ...r, project: g }))).sort((a,b) => b.updatedAt - a.updatedAt)
    const status = r => [label('watch.' + r.status), r.maintenance && label('watch.' + r.maintenance), r.model].filter(Boolean).join(' · ')
    const visit = r => run(() => visitSession(r.sessionId))
    if (summary) {
      const latest = rows[0]
      return latest && h('button', { type: 'button', className: 'ov-watch-feedback', onClick: () => visit(latest),
        title: latest.sessionId, 'data-memory': 'watch-feedback' },
        h('strong', null, label('watch.feedback')), h('span', null, [latest.project.title, latest.title, status(latest), shortDate(latest.updatedAt)].filter(Boolean).join(' · ')), icon('right', 14))
    }
    return h(Section, { id: 'watch', icon: 'clock', title: label('watch.title'), summary: String(rows.length) },
      h(Problem, { error: error || failed }),
      !error && !projects.length && h('small', null, data ? label('watch.grants') : t('loading')),
      projects.map(g => h('div', { className: 'ov-watch-project', key: g.id },
        h('label', { className: 'ov-bot-switch-row', title: g.path },
          h('span', { dir: 'auto' }, g.title),
          h('input', { type: 'checkbox', role: 'switch', checked: g.enabled, disabled: readOnly || busy,
            'data-memory': 'watchProject', onChange: e => change(g, 'watchProject', { enabled: e.target.checked }) })),
        g.enabled && h(React.Fragment, null,
          toggle(g, 'watchAuto', 'watch.auto', g.auto, g.occupied),
          h('small', null, label(g.occupied ? 'watch.occupied' : 'watch.hint')),
          h('div', { className: 'ov-watch-rows' }, g.rows.map(r =>
            h('div', { key: r.sessionId },
              h('button', { type: 'button', className: 'ov-bot-crew-link', onClick: () => visit(r), title: r.sessionId },
                h('span', null, r.title || r.sessionId), h('small', null, status(r) + ' · ' + date(r.updatedAt))),
              h('button', { type: 'button', 'data-memory': 'unwatchSession', disabled: readOnly || busy,
                title: label('watch.remove'), 'aria-label': label('watch.remove'),
                onClick: () => change(g, 'unwatchSession', { sessionId: r.sessionId }) }, icon('close', 14)))))))))
  }

  function Overview({ room, data, settings, close, wide, overview, Automations, open, toggle, hidden }) {
    const region = React.useId()
    const [editing, edit] = useState(false)
    const trigger = useRef(null)
    useLayoutEffect(() => {
      if (!editing && trigger.current) {
        trigger.current.focus({ preventScroll: true })
        trigger.current = null
      }
    }, [editing])
    function configure(event) {
      trigger.current = event?.currentTarget
      edit(true)
    }
    const main = room.id === 'cobot'
    const title = label('botInfo')
    return h('aside', { className: 'ov-bot-crew-info ov-bot-crew-overview', hidden, 'aria-label': label('overview') },
      h('div', { className: 'ov-bot-crew-line ov-bot-profile-bar', hidden: editing },
        !wide && tool('close', 'back', t('back'), close),
        h(main ? 'div' : 'button', { className: 'ov-bot-crew-identity', ...(!main && {
          type: 'button', 'data-memory': 'crew-identity', 'aria-label': title + ' · ' + room.name, title, onClick: settings }) },
          h(Face, { bot: room, size: 36 }),
          h('span', null, h('strong', { dir: 'auto' }, room.name),
            room.role && h('small', { dir: 'auto', title: room.role }, room.role))),
        !main && tool('settings', 'settings', title, settings)),
      h('div', { className: 'ov-bot-overview-body', hidden: editing }, overview?.all,
        h('section', { className: 'ov-bot-capabilities' },
          h('button', { type: 'button', className: 'ov-bot-overview-label', 'data-memory': 'crew-capabilities', 'aria-expanded': !open.folded,
            'aria-controls': region, onClick: () => toggle('folded') },
            icon('controls'), label('capabilities'), icon('down', 15)),
          h('div', { id: region, hidden: !!open.folded },
            h(AccessState.Provider, { value: { open, toggle, visible: !hidden && !editing && !open.folded } },
              h(Access, { room, data, Section }),
              h(Watch, { key: room.id, room: room.id, readOnly: data.readOnly }),
              !data.readOnly && h('div', { className:'ov-bot-profile-actions' }, executionLink(room)),
              h(Automations.Inline, { owner: room.id, name: room.name, readOnly: data.readOnly, Section })))),
        overview?.tree(configure)),
      editing && overview?.policy(() => edit(false)))
  }

  function SettingsTabs({ id, memory, select, changed }) {
    const tab = (isNote, key, name) => h('button', {
      type: 'button', role: 'tab', id: id + key, 'aria-controls': id + key + '-panel',
      'data-memory': 'crew-' + key, 'aria-selected': memory === isNote, tabIndex: memory === isNote ? 0 : -1,
      onClick: () => select(isNote),
    }, label(name), isNote && changed && h('small', null, label('unsaved')))
    function navigate(e) {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const showMemory = e.key === 'Home' ? false : e.key === 'End' || !memory
      select(showMemory)
      e.currentTarget.children[Number(showMemory)].focus()
    }
    return h('div', { className: 'ov-bot-settings-tabs', role: 'tablist', 'aria-label': label('botInfo'), onKeyDown: navigate },
      tab(false, 'profile-tab', 'profileTab'), tab(true, 'note', 'botNote'))
  }

  function Stages({ room, data }) {
    const { plan } = room
    const done = plan && plan.active === plan.stages.length
    const [note, setNote] = useState('')
    const [message, choose] = useState('')
    const [owners, assign] = useState([])
    const [reviewer, review] = useState('')
    const [planner, planWith] = useState('')
    const members = data.bots.filter(b => room.members.includes(b.id))
    const stages = note.split(/\r?\n/).filter(s => s.trim()).slice(0,12)
    const select = (value, change, label, options = members) => h('select', { value, 'aria-label':label,
      onChange:e => change(e.target.value) }, h('option',{ value:'' },label),
      options.map(b => h('option',{key:b.id,value:b.id},b.name)))
    const { busy, error, run } = useAction('cobot')
    const submit = (decision, key) => h('button', { type: 'button', 'data-decision': decision, disabled: busy || !note.trim() || (decision === 'accept' && !message) ||
      (decision === 'plan' && owners.slice(0,stages.length).some(Boolean) && stages.some((_,i) => !owners[i])),
      onClick: () => run(async () => {
        await request('stage', { room: room.id, revision: plan?.revision || 0, decision, note, message: Number(message),
          ...(decision === 'plan' && owners.slice(0,stages.length).some(Boolean) &&
            { owners: stages.map((_,i) => owners[i]), reviewer: reviewer || undefined }) })
        assign([]); review('')
        setNote(''); choose('')
      }) }, t('work.' + key))
    return h('details', { className: 'ov-bot-work', 'data-memory': 'crew-stages' },
      h('summary', null, t('work.stages'), plan && ' · ' + plan.active + '/' + plan.stages.length),
      plan && h('ol', null, plan.stages.map((s, i) => h('li', { key: i, 'aria-current': i === plan.active ? 'step' : undefined },
        members.find(b => b.id === plan.owners?.[i])?.name, plan.owners && ' · ',
        i < plan.active ? '✓ ' + s : i === plan.active ? h('strong', null, s) : s))),
      !data.readOnly && !done && plan?.owners && (room.advancing || busy
        ? h('button', { type:'button', onClick:() => request('pauseStages',{room:room.id}).catch(() => {}) }, t('work.pause'))
        : h('div',null, [false, ...(plan.reviewer ? [true] : [])].map(automatic => h('button', {
          key:String(automatic), type:'button', disabled:data.running,
          onClick:() => run(() => request('advanceStages',{ room:room.id, revision:plan.revision, automatic }))
        }, t(automatic ? 'work.autoStages' : 'work.assignStage'))))),
      plan?.reviews.map((row, i) => h('small', { key: i }, row.reviewer && (members.find(b => b.id === row.reviewer)?.name || t('work.autoReview')) + ' · ', row.stage + 1, ' · ', t('work.' + row.action),
        row.message && ' #' + row.message, ' · ', row.note)),
      !data.readOnly && h('fieldset', { disabled: data.running || busy },
        h('textarea', { value: note, rows: 3, maxLength: !plan || done ? 3000 : 320,
          placeholder: t(!plan || done ? 'work.requirements' : 'work.feedback'),
          'aria-label': t('work.stages'), onChange: e => setNote(e.target.value) }),
        !plan || done ? h(React.Fragment, null,
          select(planner, planWith, t('work.planner')),
          planner && h('button', { type:'button', disabled:!note.trim(), onClick:() => run(async () => {
            const draft = await request('draftStages',{room:room.id, note, planner})
            setNote(draft.note); assign(draft.owners); review('')
          }) }, t('work.draftStages')),
          stages.length > 0 && h('small',null,t('work.sequence')),
          stages.map((s,i) => h('label',{key:i}, (i+1) + ' · ' + s.slice(0,28),
            select(owners[i] || '', id => { const next = [...owners]; next[i]=id; assign(next); review('') }, t('work.owner')))),
          stages.length > 0 && stages.every((_,i) => owners[i]) &&
            select(reviewer, review, t('work.reviewer'),members.filter(b => !owners.includes(b.id))),
          submit('plan','plan')) : h(React.Fragment, null,
          h('select', { value: message, 'aria-label': t('work.evidence'), onChange: e => choose(e.target.value) },
            h('option', { value: '' }, t('work.evidence')),
            data.messages.filter(m => m.id > plan.after && room.members.includes(m.sender) && m.text && (!room.members.includes(plan.owners?.[plan.active]) || m.sender === plan.owners[plan.active]))
              .map(m => h('option', { key: m.id, value: m.id }, '#' + m.id + ' ' + m.text.slice(0, 42)))),
          h('div', null, submit('accept','accept'), submit('rework','rework'), submit('revise','revise')))),
      h(Problem, { error }))
  }

  function Details({ room, data, members, edit, close, back, inProgress, noteDraft, setNoteDraft, standalone, enterRoom = enter }) {
    const group = !!room.members
    const { readOnly, running, groups, note } = data
    const related = group ? [] : groups.filter(g => g.members.includes(room.id))
    const busy = readOnly || running
    // Opening during a reply still allows independent tag changes. A reply
    // starting later must not replace an editor that already contains a draft.
    const [editor] = useState(!group && !busy)
    const title = label(group ? 'groupInfo' : 'botInfo')
    const tabs = !group && !!note
    const [memory, select] = useState(false)
    const id = React.useId()
    const pane = (key, hidden) => tabs ? { id: id + key + '-panel', role: 'tabpanel', 'aria-labelledby': id + key, hidden } : {}
    const tags = room.tags || []
    const shortcut = (kind, glyph, text) => h('button', { type: 'button', 'data-memory': 'crew-' + kind,
      'aria-haspopup': 'dialog', onClick: () => edit({ kind }) }, icon(glyph), text)
    function heading(text, count, action) {
      return h('div', { className: 'ov-bot-crew-line' },
        h('h3', null, text, count > 0 && h('span', { className: 'ov-bot-profile-count' }, count)), action)
    }
    return h('aside', { className: 'ov-bot-crew-info', 'aria-label': title, 'data-settings': !group || undefined },
      !standalone && h('div', { className: 'ov-bot-crew-line ov-bot-profile-bar' },
        back && tool('overview-back', 'back', label('overview'), back),
        h('h2', null, title), tool('close', 'close', t('log.close'), close)),
      tabs && h(SettingsTabs, { id, memory, select, changed: noteDraft && noteDraft.text !== note.text }),
      h('div', { className: 'ov-bot-profile-body', ...pane('profile-tab', memory) },
        editor ? h(Editor, { data, room, kind: 'bot', close: back }) :
        h('section', { className: 'ov-bot-profile-identity' },
          h('div', { className: 'ov-bot-crew-line' },
            h(Face, { bot: group ? null : room, group: group && room, bots: data.bots, size: 44 }),
            h('div', { className: 'ov-bot-crew-grow' }, h('h3', { dir: 'auto', title: room.name }, room.name),
              room.role && h('small', { dir: 'auto', title: room.role }, room.role)),
            !readOnly && tool('edit', 'edit', label(group ? 'editGroup' : 'editBot'),
              () => edit({ kind: group ? 'group' : 'bot' }), { disabled: busy, 'aria-haspopup': 'dialog' })),
          h(ProfileText, { text: group ? room.goal : room.instructions, kind: 'intro' }),
          group && h(Stages, { key: room.id + ':' + room.plan?.revision, room, data }),
          (!readOnly || !!tags.length) && h('div', { className: 'ov-bot-crew-room-tags', 'aria-label': label('tags') },
            tags.slice(0, readOnly ? tags.length : 3).map(tag =>
              h('span', { key: tag, title: tag, dir: 'auto' }, tag)),
            !readOnly && h('button', { type: 'button', 'data-memory': 'crew-edit-tags', 'aria-haspopup': 'dialog',
              'aria-label': label('editTags'), title: label('editTags'), onClick: () => edit({ kind: 'tags' }) },
              tags.length > 3 && '+' + (tags.length - 3), icon(tags.length ? 'edit' : 'plus', 13),
              !tags.length && label('addTags'))),
          h('div', { className: 'ov-bot-profile-actions' },
            !readOnly && executionLink(room),
            group && h(React.Fragment, null,
            shortcut('automations', 'clock', t('auto.title')),
            shortcut('connectors', 'apps', t('connectors.title'))))),
        group && h('section', null,
          heading(label('members'), members.length),
          h(ProfileList, { items: members, kind: 'members', render: bot =>
            h('button', { type: 'button', className: 'ov-bot-crew-item', onClick: () => enter(bot.id) },
              h(Face, { bot, size: 26 }), h('span', { dir: 'auto', title: bot.name }, bot.name),
              bot.role && h('small', { dir: 'auto' }, bot.role)) })),
        group && note && h('section', null,
          heading(label('groupNote'), null, tool('note', 'memory', label('manage'),
            () => edit({ kind: 'note' }), { 'aria-haspopup': 'dialog' })),
          note?.text ? h(ProfileText, { text: note.text, kind: 'note' }) : h('small', null, label('noNote')),
          data.autoMemory && h(RoomMemory, { room: room.id, value: data.autoMemory, readOnly })),
        !group && (!readOnly || !!related.length) && h('section', null,
          heading(label('groups'), related.length, !readOnly &&
            tool('newgroup', 'plus', label('newgroup'), () => edit({ kind: 'newgroup', include: ['cobot', room.id] }),
              { 'aria-haspopup': 'dialog' })),
          related.length ? h(ProfileList, { items: related, kind: 'groups', render: g =>
            h('button', { type: 'button', className: 'ov-bot-crew-item', onClick: () => enterRoom(g.id) },
              h(Face, { group: g, bots: data.bots, size: 26 }),
              h('span', { dir: 'auto', title: g.name }, g.name), icon('right', 14)) }) :
            h('small', null, label('emptyGroup'))),
        !readOnly && h('section', { className: 'ov-bot-profile-remove' },
          h('button', { type: 'button', 'data-memory': 'crew-remove', className: 'ov-bot-crew-link ov-bot-crew-danger',
            disabled: busy || !!related.length || inProgress, onClick: () => edit({ kind: 'remove' }) },
            icon('trash', 15), label(group ? 'removeGroup' : 'removeBot')),
          inProgress && h('small', null, t('error.task_in_progress')),
          !!related.length && h('small', null, label('inGroup')))),
      tabs && h('div', { className: 'ov-bot-profile-body ov-bot-bot-memory', ...pane('note', !memory) },
        h(BotNote, { data, room, draft: noteDraft, setDraft: setNoteDraft })))
  }

  const needsReply = phase => ['waiting', 'awaiting_user', 'report_failed'].includes(phase)
  const active = task => needsReply(task?.phase) ||
    ['dispatching', 'executing', 'integrating', 'summarizing', 'stopping'].includes(task?.phase)

  function RoomAction({ target, close, removed }) {
    // Load the selected Bot's live settings and removal guards without changing chats.
    const { data, error } = useView('cobot', { op: 'crew', action: 'chat', room: target.id, limit: 1 }, 2200)
    const room = data?.enabled && data.bots.find(bot => bot.id === target.id && bot.id !== 'cobot')
    const [modal, edit] = useState()
    const [noteDraft, setNoteDraft] = useState()
    const inProgress = !!data?.tasks?.some(active)
    const blocked = room && (data.readOnly ? t('error.read_only') : data.running ? label('replying') :
      data.groups.some(group => group.members.includes(room.id)) ? label('inGroup') : inProgress ? t('error.task_in_progress') : undefined)
    const problem = error || (data && !room ? { code: 'conflict' } : undefined)
    if (target.kind === 'row-remove') {
      return h(Dialog, { modal: { kind: 'remove' }, room: room || target, data: room ? data : undefined,
        error: problem, blocked, close, removed })
    }
    const title = label('botInfo') + ' · ' + (room?.name || target.name)
    function enterRoom(id) { close(); enter(id) }
    return h(Modal, { title, close, ready: !!room, profile: true },
      problem ? h(Problem, { error: problem }) : !room ? h('small', { role: 'status' }, t('loading')) :
        h(Details, { standalone: true, room, data, edit, close, back: close, enterRoom, inProgress, noteDraft, setNoteDraft }),
      room && modal && h(Dialog, { modal, room, data, blocked: modal.kind === 'remove' ? blocked : undefined,
        close: () => edit(), created: enterRoom, removed }))
  }
  const projectName = p => p.title || (p.worktree?.integration ? label('integration') : p.workspaceTitle)
  const toolName = step => (step.kind || step.name) === 'other' && step.tool ? step.tool :
    step.kind ? label('activity.' + step.kind) :
    step.detail?.kind === 'file' ? label('activity.read') :
    step.detail?.kind === 'directory' ? label('listDirectory') :
    step.action === 'list' && step.detail?.scope === 'all' ? label('listAll') :
    step.action === 'list' && step.detail?.scope === 'models' ? label('listModels') :
    step.action === 'list' && step.detail?.scope === 'workspaces' ? label('listWorkspaces') :
    t('chatProgress.' + (step.action ? 'task.' + step.action : 'tool.' + step.name))

  const mergeBlocked = task => task.phase === 'awaiting_user' && !!task.reviewReason
  const hasQuestion = task => task.phase === 'awaiting_user' && !task.reviewReason && !!task.question
  function taskProgress(task) {
    const { projects, phase } = task
    if (mergeBlocked(task)) return label('task.blocked')
    if (phase === 'waiting' && projects.some(p => p.approval)) return t('approvalPending')
    if (task.resuming) return label('task.resuming')
    if (phase === 'cancelled') return t(phase)
    if (needsReply(phase) || ['summarizing', 'integrating', 'dispatching', 'stopping'].includes(phase)) return label('phase.' + phase)
    const count = projects.length
    const done = projects.filter(p => p.status === 'complete').length
    const issueLabel = receiptLabel(projects)
    if (issueLabel) return t(issueLabel)
    if (phase === 'failed') return t('failed')
    if (!count) return t('running')
    if (count === 1) return t(projects[0].status)
    const issue = projects.find(p => !['complete', 'queued', 'running', 'creating'].includes(p.status))
    if (issue) return t(issue.status)
    return done ? t('worktree.progress', { done, count }) : label('sessionsRunning', { count })
  }

  function TaskLink({ task, showTasks, reference, data, children, answering, status }) {
    if (!task) return h('button', { type: 'button', className: 'ov-bot-crew-task', disabled: true }, t('center.unavailable'))
    const canReference = !data.readOnly && reference && task.canReference
    const question = hasQuestion(task)
    return h('div', { className: 'ov-bot-crew-task-actions' },
      status,
      h('button', { type: 'button', className: 'ov-bot-crew-task', onClick: () => showTasks(task.id, active(task)) },
        icon('tasks', 15), label('viewTask'), icon('right', 13),
        (!reference || !active(task)) &&
          h('small', null, taskProgress(task))),
      canReference && h('button', { type: 'button', 'data-memory': 'crew-reference', className: 'ov-bot-crew-link',
        disabled: answering, onClick: () => reference(task, question ? { locate: true } : undefined) },
        icon('reply', 14), label(answering ? 'answering' : question ? 'answer' : 'reference')),
      children)
  }

  function Progress({ progress, privateRoom }) {
    const { name, action, preparing } = progress || {}
    const status = name ? t('chatProgress.using', { tool: toolName({ name, action }) })
      : preparing ? t('chatProgress.preparing') : t(privateRoom ? 'running' : 'chatProgress.next')
    return h('div', { className: 'ov-bot-progress', 'data-live': true },
      h('div', { className: 'ov-bot-progress-head' }, icon('running', 14), h('span', { role: 'status' }, status)))
  }

  function TaskStatus({ model, showTask, data, away }) {
    const { current, summary, badge } = model
    if (!current.length) return null
    const [first] = current
    if (current.length === 1 && first.attentionProject?.approval) return null
    const waiting = badge === 'attention'
    // Only the chat response carries message IDs. Avoid duplicating the
    // inline status until another turn, queue entry or scroll separates it.
    const latest = data.messages.at(-1)
    if (current.length === 1 && !waiting && !away && !data.queued?.length && !data.running &&
      latest && data.tasks?.some(task => task.id === first.task.id &&
        task.phase === 'executing' && (task.replyId === latest.id ||
          !task.replyId && task.requestId && latest.replyTo === task.requestId && latest.sender !== 'user'))) return null
    let status
    if (current.length === 1 && (mergeBlocked(first.task) || first.task.resuming)) {
      status = taskProgress(first.task)
    } else if (waiting) {
      status = summary
    } else if (current.length === 1 && active(first.task) && first.task.phase !== 'executing') {
      status = label('phase.' + first.task.phase)
    } else {
      status = label(current.length === 1 ? 'taskRunning' : 'tasksRunning', { count: current.length })
    }
    return h('button', { type: 'button', className: 'ov-bot-crew-progress', 'data-memory': 'crew-progress',
      'data-waiting': !!waiting || undefined, onClick: () => showTask(first.task.id, true) },
      icon(waiting ? 'clock' : 'running', 15), h('span', { role: 'status' }, status),
      h('span', null, label('viewProgress'), icon('right', 13)))
  }

  const toolIcons = {
    ovbot_sessions: 'search', ovbot_workspace: 'folder', ovbot_task: 'tasks', ovbot_connector: 'apps', ovbot_crew: 'group',
    ovbot_schedule: 'clock', ovbot_notify: 'clock', web_search: 'search', web_fetch: 'file',
    ovmemory_search: 'search', ovbot_conversation_search: 'search', ovmemory_read: 'memory',
    ovmemory_note: 'edit', ovmemory_skill: 'skills', read: 'file', edit: 'edit', search: 'search',
    shell: 'terminal', test: 'terminal', team: 'group',
  }
  const toolIcon = step => step.detail?.kind === 'file' ? 'file' : step.action === 'list' ? 'list' : toolIcons[step.kind || step.name] || 'apps'

  function toolHint({ detail }) {
    if (!detail) return
    const { path, workspace, query, title, model, offset } = detail
    const text = [path || title || query, workspace, !title && model, offset && label('toolOffset', { offset })].filter(Boolean).join(' · ')
    return text && h('span', { className: 'ov-bot-crew-hint', dir: 'auto', title: text }, text)
  }

  function ToolOutput({ detail: { room, message, id, sessionId, title, model, kind } }) {
    const { data, error } = useView('cobot', { op: 'crew', action: 'toolDetail', room, id,
      ...(sessionId ? { sessionId } : { message }) })
    if (!data) return h('div', { role: 'status' }, error ? label('toolUnavailable') : t('loading'))
    if (!data.parameters && data.output == null && !data.brief && !data.status)
      return h('small', null, label('toolEmpty'))
    return h('div', { className: 'ov-bot-crew-output' },
      data.parameters && h('div', null, h('small', null, label('toolParameters')), h('pre', { dir: 'auto' }, data.parameters)),
      data.brief && h('div', null, h('small', null, label('toolBrief')), h('p', { dir: 'auto' }, data.brief)),
      data.output != null && h('div', null, h('small', null, label('toolOutput')),
        h(kind || sessionId ? 'pre' : 'p', { dir: 'auto' }, data.output || label('toolEmpty'))),
      data.status && h('div', null, h('small', null, label('toolOutput')), t(data.status),
        title && model && h('span', null, ' · ', model)),
      data.nextOffset != null && h('small', null, label('toolNext', { offset: data.nextOffset })))
  }

  function ToolRow({ step }) {
    const [open, expand] = useState(false)
    const { state, detail } = step
    const name = toolName(step)
    const identifier = step.tool || (step.name !== 'other' && step.name)
    const status = step.webProblem
      ? typeof step.webProblem === 'number' ? 'HTTP ' + step.webProblem : label('webProblem.' + step.webProblem)
      : t(state === 'done' ? 'complete' : state)
    const row = h(detail?.id ? 'summary' : 'div', { className: 'ov-bot-crew-operation', 'data-state': state, title: status },
      icon(toolIcon(step), 16), step.retry && h('small', null, label('retry')),
      h('span', { title: name }, name),
      identifier && identifier !== name && h('code', { className: 'ov-bot-crew-tool-id', title: identifier }, identifier),
      toolHint(step),
      state === 'done' ? !detail?.id && h('span', { role: 'img', title: status, 'aria-label': status }, icon('done', 13)) :
        state !== 'waiting' && h('small', { role: 'status' }, state === 'running' && icon('running', 13), status),
      detail?.id && icon('right', 13))
    if (!detail?.id) return row
    return h('details', { className: 'ov-bot-crew-call', onToggle: e => expand(e.currentTarget.open) },
      row, open && h(ToolOutput, { key: state, detail }))
  }

  // Count calls for the summary only. Keep their actual order and outcomes
  // inside the disclosure, even when a retry repeated an earlier operation.
  function CallGroup({ calls, project, delivered }) {
    const counts = new Map()
    for (const step of calls) {
      const name = toolName(step)
      counts.set(name, (counts.get(name) || 0) + 1)
    }
    const running = calls.findLast(step => step.state === 'running')
    const failed = calls.filter(step => step.state === 'failed').length
    const historical = delivered && !running && failed > 0
    const summary = historical ? t(calls.length === 1 ? 'chatProgress.one' : 'chatProgress.calls', { count: calls.length }) :
      [...counts].map(([name, n]) => n > 1 ? name + ' × ' + n : name).join(' · ')
    const interrupted = calls.some(step => step.state === 'ended')
    const title = project ? projectName(project) + ' · ' + summary : summary
    return h('details', { className: project ? 'ov-bot-crew-project' : 'ov-bot-crew-repeat' },
      h('summary', { title },
        icon(running ? 'running' : project ? 'branch' : toolIcon(calls[0]), 15),
        h('span', { dir: 'auto' }, title),
        calls.some(step => step.retry) && h('small', null, label('retried')),
        !!failed && !historical && h('small', { 'data-state': 'failed' }, label('callsFailed', { count: failed })),
        interrupted && h('small', null, label('interrupted')),
        running && h('small', { role: 'status' }, t('running')),
        project && !running && h('small', { 'data-state': project.status },
          project.approval ? t('approvalPending') : t(receiptLabel([project]) || project.status)),
        icon('right', 13)),
      h('div', null, calls.map((step, index) =>
        h(ToolRow, { key: step.detail?.id || index, step }))))
  }

  // A public message is the boundary, regardless of the tools in between.
  function Steps({ steps, delivered }) {
    if (!steps?.length) return null
    const rows = []
    for (let i = 0; i < steps.length;) {
      const start = i
      const step = steps[i++]
      while (i < steps.length && steps[i].afterId === step.afterId) i++
      const key = step.afterId ?? step.detail?.id ?? start
      rows.push(i === start + 1 && !(delivered && step.state === 'failed') ? h(ToolRow, { key, step }) :
        h(CallGroup, { key, calls: steps.slice(start, i), delivered }))
    }
    return h('div', { className: 'ov-bot-crew-steps' }, rows)
  }

  // Project sessions supply their own recent calls, without a shared clock.
  // Keep parallel streams distinct instead of interleaving them by guesswork.
  function ProjectSteps({ task, room }) {
    const projects = task?.projects
    if (!projects?.length) return null
    return projects.filter(p => p.steps?.length).map(p => {
      const calls = p.steps.map(step => step.seq == null ? step : { ...step,
        detail: { room, sessionId: p.sessionId, id: String(step.seq) } })
      const delivered = task.phase === 'delivered'
      return projects.length === 1 ? h(Steps, { key: p.sessionId, steps: calls, delivered }) :
        h(CallGroup, { key: p.sessionId, calls, project: p, delivered })
    })
  }

  function Execution({ room, task, data, showTasks, reference, answering, prompt, detached, usingTool }) {
    const [confirm, ask] = useState(false)
    const { busy, error, run } = useAction('cobot')
    const { id, phase } = task
    const cancellable = task.canCancel && !data.readOnly
    const waiting = needsReply(phase)
    const cancel = async () => {
      if (await run('cobot', { op: 'cancelTask', room, taskId: id })) ask(false)
    }
    const single = task.projects.length === 1 && task.projects[0]
    const runningTool = usingTool || single?.steps?.at(-1)?.state === 'running'
    const status = !prompt && !(phase === 'executing' && runningTool && !task.resuming) &&
      h('span', { className: 'ov-bot-crew-phase', role: 'status' },
        icon(waiting ? 'clock' : 'running', 15), taskProgress(task),
        phase === 'waiting' && single && !single.approval && h('small', null, t(single.status)))
    return h('section', { className: 'ov-bot-crew-execution', 'data-task-id': id, 'data-phase': phase,
      'data-prompt': prompt || undefined, 'data-waiting': waiting || undefined },
      detached && h(Steps, { steps: task.steps }),
      h(ProjectSteps, { task, room }),
      mergeBlocked(task) && h('small', null, reviewHint(task.reviewReason)),
      h(TaskLink, { task, showTasks, data, reference, answering, status },
        cancellable && !confirm && h('button', { type: 'button', className: 'ov-bot-crew-stop',
          'data-memory': 'crew-cancel-task', 'aria-label': t('cancelTask'), title: t('cancelTask'),
          onClick: () => ask(true) }, icon('stop', 13), t('stop'))),
      phase === 'report_failed' && !data.readOnly && h('small', null, label('reportFailedHint')),
      cancellable && confirm && h('div', { className: 'ov-bot-crew-cancel' },
        h('strong', null, t('center.confirmCancel')), h('p', null, t('center.cancelHint')),
        h('button', { type: 'button', disabled: busy, 'data-memory': 'crew-keep-task',
          onClick: () => ask(false) }, t('center.keepTask')),
        h('button', { type: 'button', disabled: busy, 'data-memory': 'crew-confirm-task',
          onClick: cancel }, t('cancelTask'))),
      error && h(Problem, { error }))
  }

  function Message({ message, data, task, link, edit, render, showTasks, follow, pending, continuation, before, steps, usingTool,
    room, protectedRequest, reference, quote, answering, reviewLinks, delivered }) {
    const { id, sender, at, text } = message
    // Waiting for a group reply isn't a message from the room or its next speaker.
    const privateRoom = !!reference
    if (!id && !text && !privateRoom && !link) return null
    const mine = sender === 'user' && !message.viaMain
    const source = message.viaMain ? 'cobot' : sender
    const bot = !mine && find(data.bots, source)
    const group = !id && !bot && find(data.groups, sender)
    const name = mine ? label('you') : sender === 'reminder' ? label('reminder') : bot?.name || group?.name || label('former')
    const user = mine ? 'user' : 'assistant'
    const working = reference && active(task)
    return h('article', { className: 'ov-bot-crew-row', 'data-who': user, 'data-message-id': id,
      'data-question': answering || undefined,
      'data-continuation': continuation || undefined },
      h('div', { className: 'ov-bot-message', 'data-author': user },
        sender === 'reminder' && tool('reminders', 'clock', t('auto.title'),
          () => edit({ kind: 'automations' }), { 'aria-haspopup': reference ? undefined : 'dialog' }),
        (bot || group) && h('button', { type: 'button', className: 'ov-bot-crew-tool', title: name, 'aria-label': name,
          onClick: () => enter(source) }, h(Face, { bot, group, bots: data.bots, size: 31 })),
        h('div', { className: 'ov-bot-message-content' },
          !mine && h('div', { className: 'ov-bot-crew-author' }, h('strong', { dir: 'auto' }, name),
            message.viaMain ? h('small', null, label('fromMain')) : sender === 'cobot' && privateRoom && h('small', null, label('consult')),
            !id && text && data.progress?.preparing && h('span', { role: 'status',
              'aria-label': t('chatProgress.preparing') }, icon('running', 12)),
            !!at && h('time', { title: date(at) }, shortDate(at))),
          !mine && h(Steps, { steps: before, delivered }),
          mine && quote(message),
          mine && !!message.imageCount && h(MessageImages, { message }),
          text && (mine || message.viaMain || sender === 'cobot' && privateRoom || sender === 'reminder' ? h('div', { className: 'ov-bot-plain', dir: 'auto' }, text) :
            message.reveal ? h(ReplyText, { text, render, running: !id, timing: message.reveal, follow, replyFiles: message.replyFiles }) :
            h(Body, { text, render, running: !id, replyFiles: message.replyFiles })),
          id && sender === room && link && task && reviewLinks?.(task, message.referenceSessionId),
          !mine && h(Steps, { steps, delivered }),
          (privateRoom || link) && !usingTool && (pending || !id && (!text || data.progress?.name)) && (!working || data.progress?.name) &&
            h(Progress, { progress: data.progress, privateRoom }))),
      mine && h(Steps, { steps, delivered }),
      working ? h(Execution, { key: task.id, room, task, data, showTasks, reference, answering,
        usingTool: steps?.at(-1)?.state === 'running' || before?.at(-1)?.state === 'running',
        prompt: hasQuestion(task) && questionRow(message, task, room) }) :
        link && h(React.Fragment, null, reference && h(ProjectSteps, { task, room }),
          h(TaskLink, { task, data, showTasks, reference })),
      !!id && !working && !data.readOnly && h('div', { className: 'ov-bot-crew-controls' },
        text && tool('relay', 'forward', label('relay'), () => edit({ kind: 'relay', message, name })),
        text && data.note && tool('remember', 'memory', label('remember'), () => edit({ kind: 'note', message })),
        tool('removeMessage', 'trash', label('removeMessage'), () => edit({ kind: 'removeMessage', message }),
          { disabled: data.running || protectedRequest, ...(protectedRequest && { title: t('error.task_in_progress') }) })))
  }

  // Older pages are fetched only on request. useView discards these as well
  // as the live page when the connection changes or the room is removed.
  function Queued({ entry, room, readOnly, quote, report }) {
    const { busy, run } = useAction('cobot')
    function withdraw() {
      report()
      return run(() => request('withdraw', { room, id: entry.id }).catch(report))
    }
    return h(QueuedMessage, { entry, quote: quote(entry), disabled: busy, onWithdraw: !readOnly && withdraw })
  }

  // A question is a particular bot reply to a particular user request.
  // Recheck both links when loading an older page or refreshing the task.
  function sameQuestion(task, target, room) {
    return !!task && !!task.id && task.id === target.id && (!task.room || task.room === room) && task.canReference &&
      Number.isSafeInteger(task.requestId) && task.requestId > 0 && Number.isSafeInteger(task.replyId) && task.replyId > task.requestId &&
      hasQuestion(task) && task.requestId === target.requestId &&
      task.replyId === target.replyId
  }
  const questionRow = (message, task, room) => message.room === room && message.sender === room &&
    message.id === task.replyId && (message.replyTo === task.requestId || message.referenceTaskId === task.id)

  function History({ room, page, data, edit, render, showTasks, jump, locate, follow, live, reference, quote, question, shown, reviewLinks }) {
    const [expand, show] = useState(false)
    const first = page.messages[0]
    const earlier = jump && !jump.failed && first && Number(jump.origin) < Number(first.id)
    const previous = useView(expand && page.more && first ? 'cobot' : null,
      { op: 'crew', action: 'chat', room, before: first?.id, limit: 100 })
    useLayoutEffect(() => {
      if (!jump || jump.failed) return
      if (earlier && page.more && !previous.error) return show(true)
      const message = jump.replyId
        ? page.tasks?.some(task => sameQuestion(task, jump, room)) && page.messages.find(m => questionRow(m, jump, room))
        : page.messages.find(m => m.room === room && String(m.id) === jump.origin && m.taskId === jump.id)
      locate(message)
    }, [jump, page, previous.error])
    // A worker can report after unrelated turns. Only the original request and
    // its own replies may host the execution, including across history pages.
    const messages = page.messages.filter(m => m.room === room)
    const last = messages.at(-1)
    const tasks = (page.tasks || []).filter(t => !t.room || t.room === room)
    const reporting = live && data.reportingTaskId && tasks.find(t => t.id === data.reportingTaskId)
    const requestId = reporting?.requestId ?? data.progress?.requestId
    const pending = live && !live.text && last?.id > requestId && last.sender === live.sender &&
      (last.replyTo ? last.replyTo === requestId : !reporting) && last
    const botReplies = messages.filter(m => m.sender === room && m.replyTo)
    const replies = new Map(botReplies.map(m => [m.replyTo, m]))
    const byId = new Map(botReplies.map(m => [m.id, m]))
    const links = new Map()
    const before = new Map(), after = new Map(), delivered = new Set()
    let usingTool = false
    function place(calls, origin, fallback, task) {
      if (!reference || !calls?.length) return
      for (const call of calls) {
        const reply = byId.get(call.afterId)
        const next = !reply && call.afterId != null && botReplies.find(m => m.replyTo === origin && m.id > call.afterId)
        // Older records and missing pages have no usable anchor. Keep the
        // existing turn association, never attach to a different request.
        const target = reply && reply.replyTo === origin ? reply : next || fallback
        const map = (next || call.afterId != null && call.afterId === origin) && target.sender !== 'user' ? before : after
        // A public update can carry earlier calls while the task link sits on its final answer.
        if (task?.phase === 'delivered') delivered.add(target)
        if (!map.has(target)) map.set(target, [])
        map.get(target).push(call)
        if (origin === requestId && call.state === 'running') usingTool = true
      }
    }
    const detached = []
    const displayed = new Set(shown)
    const owners = new Map(messages.filter(m => m.taskId).map(m => [m.taskId, m]))
    for (const task of tasks) {
      if (task.requestId && !owners.has(task.id)) owners.set(task.id, undefined)
    }
    for (const [id, message] of owners) {
      if (displayed.has(id)) continue
      const task = tasks.find(t => t.id === id)
      if (id === question?.id) {
        const target = messages.find(m => questionRow(m, question, room))
        if (target) {
          links.set(target, data.tasks?.find(t => t.id === id) || task)
          displayed.add(id)
          place(message?.steps || task?.steps, question.requestId, target)
        }
        continue
      }
      const reply = task?.replyId && messages.find(m => m.id === task.replyId)
      const drafting = live && task && (task === reporting ? live.text :
        !task.replyId && message?.sender === 'user' && message.id === requestId)
      const anchor = drafting ? pending || live : reply || replies.get(task?.requestId) || message
      if (anchor) {
        links.set(anchor, task)
        displayed.add(id)
        place(message?.steps || task?.steps, task?.requestId || message?.id, anchor, task)
      } else if (reference && active(task) && page === data) {
        detached.push(task)
        displayed.add(id)
      }
    }
    for (const message of messages) {
      if (message.taskId || !message.steps?.length) continue
      const anchor = live && message.id === requestId ? pending || live : replies.get(message.id)
      place(message.steps, message.id, anchor || message)
    }
    function row(message, prev) {
      const origin = message === live ? requestId : message.replyTo
      return h(Message, { key: message.id || 'live', room, message, data, render, edit, follow, showTasks, reference, quote, reviewLinks,
        answering: !!question && questionRow(message, question, room),
        continuation: !!origin && message.sender === room && prev?.sender === room && prev.replyTo === origin,
        pending: message === pending, before: before.get(message), steps: after.get(message), usingTool,
        link: links.has(message), task: links.get(message), delivered: delivered.has(message),
        protectedRequest: !!message.taskId && tasks.some(t => t.id === message.taskId && active(t)) })
    }
    return h(React.Fragment, null,
      page.more && first && (!expand ?
        h('button', { type: 'button', className: 'ov-bot-crew-link', onClick: () => show(true) }, label('older')) :
        previous.error ? h(Problem, { error: previous.error }) : !previous.data ? t('loading') :
          h(History, { room, page: previous.data, data, edit, render, showTasks, reference, quote, question, reviewLinks,
            jump: earlier && jump, locate, shown: displayed })),
      detached.map(task => h(Execution, { key: task.id, room, task, data, showTasks, reference, detached: true })),
      messages.map((message, i) => row(message, messages[i - 1])),
      live && !pending && (!active(reporting) || live.text) && row(live, last))
  }

  const { AddMenu, ModelMenu, useImages, MessageImages, QueuedMessage } = createComposerMenus({ React, h, t, icon, useView, crew: true })
  function BotModel({ room, data, disabled, field, run }) {
    return h(ModelMenu, { field, model: room.model, inherited: data.defaultModel, ceiling: data.modelCeiling, bot: true, disabled: disabled || data.running,
      session: data.contexts?.find(row => row.bot === room.id)?.session,
      onModel: choice => run(() => request('saveBot', { bot: { id: room.id, model: choice || null } })) })
  }

  const { usePicker, serialize } = createMentions({ React, h, t, icon, call, useView, hasFileMention })
  function Composer({ room, members, data, field, draft, write, submission, sent, model, locating, answering }) {
    const { busy, error: actionError, run, clearError } = useAction()
    const [side, showSide] = useState()
    const error = actionError || submission.error
    const locked = busy || !!submission.pending || data.readOnly
    const group = !!room.members
    const target = !group && draft.reference
    const selected = target && model.byId.get(target.id)
    const current = target && (selected?.task || data.tasks?.find(task => task.id === target.id))
    const unavailable = target?.replyId ? !answering : current && (!current.canReference ||
      target.sessionId && !current.projects?.some(p => p.sessionId === target.sessionId))
    const pending = target && ['dispatching', 'executing', 'integrating', 'waiting'].includes((current || target).phase)
    const linked = data.reportingTaskId || data.messages.at(-1)?.taskId ||
      data.messages.some(m => m.taskId && m.id === data.progress?.requestId)
    const { text, files } = serialize(draft)
    const announceOnly = group && !!draft.announceOnly
    const targets = group && crewTargets(text, room, data.bots, files)
    const audience = !group ? '' : announceOnly ? label('announcement')
      : targets.length === 1 ? label('recipient', { name: find(members, targets[0])?.name })
      : targets.length ? label('recipients', { count: targets.length }) : label('groupVisible')
    const picker = usePicker(field, draft, write, locked, members.map(m => m.workspaceIds), {
      room: room.id, members: group ? [...members, { id: 'all', name: label('all') }] : undefined,
      face: bot => bot.id === 'all' ? h('span', null, icon('group')) : h(Face, { bot, size: 27 }),
    })
    const media = useImages(field, draft, write, locked, picker.close)
    const disabled = locked || media.reading
    const canSend = !disabled && !locating && !unavailable &&
      (text || draft.images.length) && text.length <= 24000
    async function send(e) {
      e.preventDefault()
      if (!canSend) return
      picker.close()
      const images = draft.images.map(img => img.src)
      clearError()
      if (/^\/side\+?(?:\s|$)/i.test(text.trim())) {
        const contextual = /^\/side\+/i.test(text.trim())
        const question = text.trim().slice(contextual ? 6 : 5).trim()
        if (!question || files.length || images.length || group || target) {
          showSide({ room: room.id, text: t('crew.sideHint') })
          return false
        }
        return submission.side(question, showSide, contextual, side?.thread)
      }
      if (await submission.submit({ op: 'crew', action: 'send', text, ...(target && { taskId: target.id }),
        ...(announceOnly && { announceOnly }),
        ...(target?.sessionId && { referenceSessionId: target.sessionId }),
        ...(files.length && { files }), ...(images.length && { images }) })) {
        media.clearError()
        sent()
        field.current?.focus()
      }
    }
    async function retry() {
      if (await run(() => request('retry', { room: room.id, id: data.retryId }))) sent()
    }
    function chip(file) {
      const title = t('mentionRemove', { file: file.title + '/' + file.path })
      return h('button', { key: file.token, type: 'button', disabled, 'data-memory': 'chat-reference',
        title, 'aria-label': title, onClick: () => {
          write(draft.text, draft.files.filter(f => f !== file))
          field.current?.focus()
        } }, icon('file', 14), h('span', null, file.title + '/' + file.path), icon('close', 13))
    }
    const issue = media.error ? t('error.' + media.error) : text.length > 24000 ? t('memoryFailure.model_input_limit') :
      error || data.error ? explain(error || { code: data.error }) : null
    return h(React.Fragment, null,
      side?.room === room.id && h('aside', { className: 'ov-bot-side-answer', role: 'status' },
        h('button', { type: 'button', onClick: () => showSide(null), 'aria-label': t('close') }, '×'),
        h('strong', null, t(side.thread ? 'work.followSide' : 'crew.sideAnswer')), h('div', null, side.text)),
      issue && h('p', { role: 'alert' }, issue, !!data.retryId && !media.error && !data.readOnly &&
        h('button', { type: 'button', className: 'ov-bot-crew-link', disabled: disabled || data.running, onClick: retry,
          'data-memory': 'crew-retry' }, label(group ? 'retryGroup' : 'retry'))),
      data.readOnly ? h('small', null, t('error.read_only')) :
      h('form', { className: 'ov-bot-composer', onSubmit: send },
        picker.popup,
        target && h('div', { className: 'ov-bot-crew-reference', 'data-reply': answering || undefined,
          'data-task-id': !unavailable ? target.id : undefined },
          h('div', null, icon(answering ? 'reply' : 'tasks', 15),
            h('strong', null, label(answering ? 'replyTask' : target.sessionId ? 'referenceSession' : 'reference')),
            !unavailable && h('span', { dir: 'auto', title: target.sessionId ? target.title : selected?.title || target.title },
              target.sessionId ? target.title : selected?.shortTitle || target.title),
            tool('unreference', 'close', label('unreference'), () => {
              write(draft.text, draft.files, draft.images, null)
              field.current?.focus()
            }, { disabled })),
          (unavailable || pending) && h('small', { role: 'status', dir: 'auto' },
            unavailable ? label('referenceUnavailable') : label('referenceHint')),
          !unavailable && !!(draft.files.length || draft.images.length) && h('small', null, label('referenceFilesHint'))),
        media.preview,
        !!draft.files.length && h('div', { className: 'ov-bot-references' }, draft.files.map(chip)),
        h('textarea', { ref: field, rows: 1, value: draft.text, maxLength: 24000, readOnly: disabled, dir: 'auto',
          placeholder: group ? label('groupWrite') : !target && model.current.length ? label('followUpWrite') :
            t('write', { name: room.name }),
          'aria-label': t('write', { name: room.name }),
          ...picker.input, onPaste: media.paste,
          onKeyDown: e => { if (!picker.keyDown(e) && e.key === 'Enter' && !e.shiftKey) void send(e) } }),
        h('div', { className: 'ov-bot-compose-bar' },
          media.input, h(AddMenu, { disabled, group, onFiles: picker.toggle, onImage: media.choose }),
          !group && h('span', { className: 'ov-bot-compose-hint', 'aria-hidden': true }, t('composerNewline')),
          !announceOnly && h(ContextWindow, { rows: data.contexts, targets }),
          !group && h(BotModel, { room, data, disabled, field, run }),
          group && h('label', { className: 'ov-bot-crew-check', title: label('announcement') },
            h('input', { type: 'checkbox', name: 'announceOnly', disabled, checked: announceOnly,
              onChange: e => write(draft.text, draft.files, draft.images, null, e.target.checked) }), label('announceOnly')),
          group && h('small', { title: audience, 'aria-live': 'polite', 'data-multiple': announceOnly || targets.length > 1 || undefined }, audience),
          h('div', { className: 'ov-bot-compose-actions' }, data.running &&
            tool('stop', 'stop', linked ? label('stopReply') : t('stop'),
              () => run(() => request('cancel', { room: room.id })), { disabled: busy }),
            h('button', { type: 'submit', disabled: !canSend, 'data-memory': 'crew-send', title: t('send'),
              'aria-label': t('send') }, icon('up', 20))))))
  }

  // The hub already follows settings. The overview only polls while expanded.
  // Parent revocation also withdraws grants delegated by the main assistant.
  function MainWorkspaces({ settings, readOnly, Section }) {
    const { open, visible } = React.useContext(AccessState)
    const { data, error } = useView(settings ? null : 'settings', {}, visible && open.workspaces ? 15000 : 0)
    const { busy, error: failed, run } = useAction()
    const current = settings || data
    const spaces = current?.workspaces || []
    const count = spaces.filter(w => w.path && w.granted).length
    const locked = readOnly || current?.readOnly || !current?.cobotEnabled || busy
    const title = label('workspaces')
    const summary = current ? label(count ? 'grantCount' : 'noAccess', { count }) : error ? '' : t('loading')
    function grant({ id, title, path, granted }) {
      const disabled = !!(locked || !path)
      const name = title || path || id
      return h('label', { key: id, 'data-workspace': id, className: 'ov-bot-switch-row', title: path },
        icon('folder', 17),
        h('span', { dir: 'auto' }, name, !path ? h('small', null, t('prefs.unavailable')) :
          title && h('small', { dir: 'auto' }, path)),
        h('input', { type: 'checkbox', role: 'switch', 'data-memory': 'workspace-grant',
          'aria-label': [t('access'), name, title && path].filter(Boolean).join(' · '),
          disabled, checked: !!(path && granted), onChange: e => !disabled && run('configure', {
            setting: 'workspace', workspaceId: id, path, value: e.target.checked,
          }) }))
    }
    return h(Section, { id: 'workspaces', icon: 'folder', title, summary },
      current ? h(React.Fragment, null,
        h('small', null, t('accessHint')),
        h(Problem, { error: failed }),
        spaces.length ? h('div', { className: 'ov-bot-main-grants' }, spaces.map(grant)) : h('small', null, t('noWorkspaces'))) :
        error ? h(Problem, { error }) : h('small', { role: 'status' }, t('loading')))
  }

  function AccessDialog({ room, title, name, busy, close, children }) {
    const dialog = useRef()
    useLayoutEffect(() => {
      const node = dialog.current
      node.showModal()
      return () => node.close()
    }, [])
    return h('dialog', { className: 'ov-bot-connector-panel', ref: dialog, 'data-owner': room,
      'aria-label': title + ' · ' + name, onKeyDown: e => e.stopPropagation(),
      onCancel: e => { e.preventDefault(); close() },
      onClick: e => { if (e.target === dialog.current) close() } },
      h('div', { className: 'ov-bot-room-access', 'aria-busy': busy },
        h('div', { className: 'ov-bot-room-bar' },
          h('h2', null, title, h('span', { dir: 'auto', title: name }, name)),
          h('button', { type: 'button', 'data-memory': 'connector-close', 'aria-label': label('close'),
            onClick: close }, icon('close', 18))),
        h('div', { className: 'ov-bot-room-access-body' }, children)))
  }

  function BotPermissions({ room, data, settings, close, onSettings, onSkills }) {
    const [open, expand] = useState({ workspaces: true, connectors: room.id === 'cobot' })
    const [warning, warn] = useState(false)
    const body = useRef()
    const toggle = key => expand(previous => ({ ...previous, [key]: !previous[key] }))
    // A folded editor may contain a pending workspace or skill grant. Reveal
    // that section before following a link or leaving the dialog.
    function leave(next) {
      const pending = body.current?.querySelector('.ov-bot-access-actions')
      if (pending) {
        const section = pending.closest('.ov-bot-crew-capability')
        expand(previous => ({ ...previous, [section.dataset.id]: true }))
        warn(true)
        return
      }
      close()
      next?.()
    }
    return h(AccessDialog, { room: room.id, title: label('capabilities'), name: room.name, close: () => leave() },
      h('div', { className: 'ov-bot-bot-permissions', ref: body, onClickCapture: () => warn(false) },
        warning && h('small', { role: 'alert' }, t('prefs.finishAccess')),
        h(AccessState.Provider, { value: { open, toggle, visible: true } },
          h(Access, { room, data, settings, Section,
            manageApps: () => leave(() => onSettings ? onSettings('apps') : openHub('assistant', { tab: 'apps', room: room.id })),
            manageSkills: () => leave(onSkills || (() => openHub('skills'))) }))))
  }

  // The directory supplies each bot's own workspace list. The primary row
  // still works while the directory is loading, using the hub's settings.
  function AssistantPermissions({ settings, onPermissions, onSettings, onSkills }) {
    const { data, error } = useView('cobot', { op: 'crew', action: 'list' }, 5000)
    const [selected, select] = useState()
    const bots = data?.bots.filter(bot => bot.id !== 'cobot') || []
    const current = find(bots, selected)
    const count = settings.workspaces.filter(w => w.path && w.granted).length
    const primary = { id: 'cobot', name: label('primary') }
    function row(bot, total, onClick) {
      const main = bot.id === 'cobot'
      return h('button', { type: 'button', key: bot.id, className: 'ov-bot-pref-assistant',
        'data-memory': main ? 'main-permissions' : 'bot-permissions', 'data-bot': bot.id,
        'aria-haspopup': 'dialog', onClick },
        h(Face, { bot, size: 38 }),
        h('span', null, h('strong', { dir: 'auto' }, bot.name), h('small', null, t('prefs.grantedCount', { count: total }))),
        h('span', null, label('capabilities'), icon('right', 15)))
    }
    return h(React.Fragment, null,
      h('div', { className: 'ov-bot-pref-assistants' },
        row(primary, count, onPermissions),
        bots.map(bot => row(bot, bot.workspaceIds?.length || 0, () => select(bot.id)))),
      h(Problem, { error }),
      !data && !error && h('small', { role: 'status' }, t('loading')),
      current && h(BotPermissions, { key: current.id, room: current, data: { ...data, readOnly: data.readOnly || settings.readOnly },
        close: () => select(undefined), onSettings, onSkills }))
  }

  function Connectors(props) {
    const { room, name, readOnly, settings } = props
    if (room === 'cobot') return h(BotPermissions, { ...props, room: { id: room, name },
      data: { readOnly: readOnly || settings?.readOnly, enabled: settings?.cobotEnabled } })
    return h(RoomConnectors, props)
  }

  function RoomConnectors({ room, name, group, readOnly, close, onSettings }) {
    const { data, error } = useView('cobot', { op: 'crew', action: 'connectors', room })
    const { busy, error: failed, run } = useAction('cobot')
    const locked = readOnly || data?.readOnly
    function item({ id, name, enabled, allowed }) {
      const known = id === 'github' || id === 'feishu'
      const app = known ? t('connectors.' + id) : name
      const scope = enabled ? known && t('connectors.' + id + 'Scope') : t('connectors.enableFirst')
      const disabled = !!(locked || busy || !enabled)
      return h('label', { key: id, className: 'ov-bot-switch-row' },
        h('span', null, app, scope && h('small', null, scope)),
        h('input', { type: 'checkbox', role: 'switch', 'data-memory': 'room-connector', 'data-app': id,
          'aria-label': t('connectors.read', { name: app }), disabled, checked: !!(enabled && allowed),
          onChange: e => !disabled && run('cobot', {
            op: 'crew', action: 'setConnector', room, app: id, enabled: e.target.checked,
          }) }))
    }
    return h(AccessDialog, { room, title: t('connectors.title'), name, busy, close },
      h('p', null, t('connectors.' + (group ? 'groupHint' : 'botHint'))),
      h(Problem, { error: failed || error }),
      locked && h('small', null, t('error.read_only')),
      !error && !data && h('small', { role: 'status' }, t('loading')),
      data?.items.map(item),
      !locked && h('button', { type: 'button', 'data-memory': 'connector-settings', disabled: busy,
        onClick: () => {
          close()
          if (onSettings) onSettings('apps')
          else openHub('assistant', { tab: 'apps', room })
        } },
      t('connectors.manage'), icon('right', 15)))
  }

  // Wide chats remember a collapsed overview per assistant. In a narrow
  // chat the overview replaces the thread only until the user returns.
  function useSidebar(id, group, thread, follow) {
    const shell = useRef(null)
    const [sidebar, toggle] = useState()
    const [wide, resize] = useState(false)
    const [hidden, hide] = useState(folded.has(id))
    const [open, setOpen] = useState({})
    const toggleRow = key => setOpen(current => ({ ...current, [key]: !current[key] }))
    const visible = group ? sidebar ?? wide : wide ? !hidden : !!sidebar
    function setVisible(value) {
      if (group || !wide) return toggle(value)
      if (value) folded.delete(id)
      else folded.add(id)
      hide(!value)
    }
    useLayoutEffect(() => {
      const observer = new ResizeObserver(() => {
        const desktop = shell.current.clientWidth >= 744
        resize(desktop)
        if (!group && desktop) toggle(false)
        follow()
      })
      observer.observe(shell.current)
      observer.observe(thread.current)
      return () => observer.disconnect()
    }, [])
    return { shell, wide, visible, setVisible, open, setOpen, toggleRow }
  }

  function Chat({ room, data, render, Automations, useRoomTasks, takeTask, renderApprovals }) {
    const field = useRef(null)
    // A message may be delivered before the withdrawal reaches the host.
    // Its queue row will disappear, so keep the error with the conversation.
    const [withdrawError, reportWithdrawal] = useState()
    const submission = useDraft(room.id)
    const { draft } = submission
    function write(text, files = draft.files, images = draft.images, reference = draft.reference, announceOnly = draft.announceOnly) {
      const next = { text, files, images, reference, announceOnly }
      submission.write(next)
    }
    const [modal, setModal] = useState()
    const [tasks, showTasks] = useState()
    const [taskVisit, visit] = useState(0)
    const [jump, seek] = useState()
    const [settings, configure] = useState(false)
    // Chat is keyed by room. Keep an unsaved note here while the user visits the overview.
    const [noteDraft, setNoteDraft] = useState()
    const [locateTask, jumpToTask] = useState()
    const selectTask = id => jumpToTask(id && { id })
    const [away, setAway] = useState(false)
    const thread = useRef(null)
    const log = useRef(null)
    const hasLog = !!(data.messages.length || data.running || data.queued?.length || jump && !jump.failed)
    // null while reading history, otherwise the last position we followed.
    const pinned = useRef(0)
    const group = !!room.members
    const members = group ? room.members.map(id => find(data.bots, id)).filter(Boolean) : [room]
    const { shell, wide, visible, setVisible, open, setOpen, toggleRow } = useSidebar(room.id, group, thread, follow)
    const details = !tasks && visible
    const focusPanel = useRef(false)
    function edit(target) {
      if (target?.kind !== 'automations' || group) return setModal(target)
      backToOverview()
      setOpen(current => ({ ...current, folded: false, automations: true }))
      focusPanel.current = 'automations'
    }
    function backToOverview() {
      showTasks()
      setDetails(true)
      if (settings) focusPanel.current = 'settings'
    }
    function closePanel() {
      showTasks()
      setDetails(false)
    }
    function setDetails(open) {
      focusPanel.current = true
      configure(false)
      setVisible(open)
    }
    function showTask(id, working) {
      if (group || !working) return showTasks(id)
      showTasks()
      selectTask(id)
      setDetails(true)
    }
    function returnToChat() {
      showTasks()
      if (!wide) setVisible(false)
    }
    // The owner's overview links to a message (also for archived tasks).
    // A pet alert links to a task in this room's own task center instead.
    useLayoutEffect(() => {
      const target = takeTask?.()
      if (target?.origin) {
        returnToChat()
        seek({ id: target.id, origin: target.origin })
      } else if (target) {
        seek()
        // The panel may have gone back to its list since a prior alert for this task.
        visit(value => value + 1)
        showTasks(target)
      } else latest()
    }, [takeTask])
    function currentQuestion(target) {
      if (!target?.replyId || data.readOnly) return
      const task = model.byId.get(target.id)?.task
      const live = data.tasks?.find(item => item.id === target.id)
      if (live && !sameQuestion(live, target, room.id) || task && !sameQuestion(task, target, room.id)) return
      if (!data.messages.length || (data.messages[0].id <= target.replyId &&
        !data.messages.some(message => questionRow(message, target, room.id)))) return
      return live || task
    }
    function compose(task, options) {
      returnToChat()
      if (!options?.locate) return applyReference(task, false, options?.project)
      const valid = sameQuestion(task, task, room.id) && currentQuestion(task)
      seek(valid ? { id: task.id, requestId: task.requestId, replyId: task.replyId, origin: String(task.replyId) }
        : { failed: true })
    }
    function applyReference(task, answer = false, project) {
      seek()
      const title = task && (model.byId.get(task.id)?.shortTitle || task.title ||
        data.messages.find(m => m.taskId === task.id)?.text?.slice(0, 48) ||
        task.projects?.[0] && projectName(task.projects[0]) || t('userTask'))
      write(draft.text, draft.files, draft.images, task ? { id: task.id, title: project && projectName(project) || title,
        phase: task.phase, ...(project && { sessionId: project.sessionId }),
        ...(answer && { requestId: task.requestId, replyId: task.replyId }) } : null)
      requestAnimationFrame(() => field.current?.focus({ preventScroll: true }))
    }
    const reference = !group && compose
    useLayoutEffect(() => {
      if (!focusPanel.current) return
      const target = !details ? 'info' : settings ? 'overview-back' :
        typeof focusPanel.current === 'string' ? focusPanel.current : wide ? 'info' : 'close'
      focusPanel.current = false
      const node = shell.current.querySelector('.ov-bot-crew-info:not([hidden]) [data-memory=crew-' + target + '], .ov-bot-crew-head [data-memory=crew-' + target + ']')
      node?.focus({ preventScroll: true })
      if (target === 'automations') node?.parentElement.scrollIntoView({ block: 'nearest' })
    })
    const { model, panel, overview, loading, reviewLinks } = useRoomTasks({ room: room.id, name: room.name, target: tasks, render,
      privateRoom: !group, visible: details && !group && !settings, selectTask, locateTask, showTasks, reference,
      readOnly: data.readOnly, back: !group && backToOverview, close: group ? () => showTasks() : closePanel,
      dispatch: () => compose(),
      origin: task => {
        returnToChat()
        seek(data.messages.length ? { id: task.id, origin: String(task.origin) } : { failed: true })
      } })
    useRoomRead(room.id, data.unreadId, !data.readOnly && !modal && !panel && !away && (wide || !details) &&
      !!data.unreadId && data.messages.some(m => m.id === data.unreadId))
    const question = currentQuestion(draft.reference)
    const taskLabel = [group ? t('activity') : label('overview'), model.summary].filter(Boolean).join(' · ')
    const badge = !!model.count && h('b', { 'data-badge': model.badge }, model.count)
    function quote({ referenceTaskId, referenceSessionId, replyTo }) {
      if (loading || group || (!referenceTaskId && !replyTo)) return
      const item = model.byId.get(referenceTaskId)
      const project = referenceSessionId && item?.task.projects?.find(p => p.sessionId === referenceSessionId)
      if (!item || referenceSessionId && !project) return h('small', null, t('center.unavailable'))
      const title = project ? projectName(project) : item.title
      return h('button', { type: 'button', className: 'ov-bot-task-quote', 'data-memory': 'crew-linked-task',
        title, 'aria-label': label('viewTask') + ' · ' + title,
        onClick: () => showTask(item.task.id, item.running) },
        icon('tasks', 14), h('span', { dir: 'auto' }, project ? title : item.shortTitle), icon('right', 12))
    }
    function locate(message) {
      const node = message && thread.current?.querySelector('[data-message-id="' + Number(message.id) + '"]')
      if (!node) return seek({ failed: true })
      if (jump.replyId) {
        const task = currentQuestion(jump)
        if (!task) return seek({ failed: true })
        pinned.current = null
        node.scrollIntoView({ block: 'center' })
        return applyReference(task, true)
      }
      pinned.current = null
      node.tabIndex = -1
      node.addEventListener('blur', () => node.removeAttribute('tabindex'), { once: true })
      node.scrollIntoView({ block: 'center' })
      node.focus({ preventScroll: true })
      seek()
    }
    function latest() {
      const node = thread.current
      if (!node) return
      node.scrollTop = node.scrollHeight
      pinned.current = node.scrollTop
      setAway(false)
    }
    function follow() {
      if (pinned.current !== null) latest()
    }
    // Host Markdown can finish rendering after the messages and viewport settle.
    useLayoutEffect(() => {
      if (!log.current) return
      const observer = new ResizeObserver(follow)
      observer.observe(log.current)
      return () => observer.disconnect()
    }, [hasLog])
    return h('div', { className: 'ov-bot-crew-chat', ref: shell, 'data-narrow-detail': !wide && details || undefined,
      onKeyDown: e => {
        if (modal) return
        if (panel) consumeEscape(e, () => showTasks())
        else if (details) consumeEscape(e, () => settings ? backToOverview() : setDetails(false))
      } },
      h('div', { className: 'ov-bot-crew-main', 'data-private': !group || undefined },
        h(Top, { title: room.name },
          group && h('button', { type: 'button', className: 'ov-bot-crew-faces', disabled: data.running || data.readOnly,
            title: label('editGroup'), 'aria-label': label('editGroup'), onClick: () => edit({ kind: 'group' }) },
            members.slice(0, 4).map(bot => h(Face, { key: bot.id, bot, size: 24 })),
            h('small', null, label('count', { count: members.length }))),
          group && h('button', { type: 'button', className: 'ov-bot-crew-tool', 'data-memory': 'crew-tasks',
            title: taskLabel, 'aria-label': taskLabel, 'aria-haspopup': 'dialog', 'aria-expanded': !!tasks,
            onClick: () => showTasks(!tasks) }, icon('tasks'), badge),
          group && data.note && tool('note', 'memory', label('groupNote'), () => edit({ kind: 'note' })),
          h('button', { type: 'button', className: 'ov-bot-crew-tool', 'data-memory': 'crew-info',
            'aria-expanded': details || (!group && !!tasks), title: group ? label('groupInfo') : taskLabel,
            'aria-label': group ? label('groupInfo') : taskLabel,
            onClick: () => { showTasks(); setDetails(!details && (group || !tasks)) } },
            icon('pane'), !group && !details && !tasks && badge)),
        h('div', { className: 'ov-bot-thread', tabIndex: 0, ref: thread, 'data-away': away || undefined,
          onScroll: e => {
            const node = e.currentTarget
            // A scroll event from latest() may arrive after the log grew again.
            if (node.scrollTop === pinned.current) return
            const nearEnd = node.scrollHeight - node.clientHeight - node.scrollTop < 70
            pinned.current = nearEnd ? node.scrollTop : null
            setAway(!nearEnd)
          } },
          hasLog ? h('div', { className: 'ov-bot-log', role: 'log', ref: log },
            h(History, { room: room.id, page: data, data, edit, render, showTasks: showTask, jump, locate, follow, reference, quote, question, reviewLinks,
              live: data.running && (data.draft || data.progress || { sender: room.id }) }),
            data.queued?.map(entry => h(Queued, { key: entry.id, entry, room: room.id, readOnly: data.readOnly, quote,
              report: reportWithdrawal }))) :
          h('div', { className: 'ov-bot-welcome' },
            h(Face, { bot: group ? null : room, group: group && room, bots: data.bots, size: 64 }),
            h('h2', { dir: 'auto' }, room.name),
            (!group || room.goal) && h('p', { dir: 'auto' }, group ? room.goal : room.instructions || room.role || label('botHello')),
            group && h('small', null, label('groupReplies')))),
        h('footer', null, away && h('button', { type: 'button', className: 'ov-bot-crew-latest', onClick: latest }, t('chatLatest')),
          withdrawError && h('p', { role: 'alert' }, explain(withdrawError),
            tool('dismiss-withdrawal', 'close', label('close'), () => reportWithdrawal())),
          jump && h('div', { className: 'ov-bot-center-jump', role: 'status' },
            t(jump.failed ? 'center.unavailable' : 'center.locating'),
            h('button', { type: 'button', onClick: () => seek() }, t(jump.failed ? 'log.close' : 'cancel'))),
          !group && h(TaskStatus, { model, showTask, data, away }),
          !data.readOnly && renderApprovals?.(room.id, data.nativeSession ? { ...model, nativeSession: data.nativeSession } : model),
          !group && h(Watch, { key: room.id, room: room.id, summary: true }),
          h(Composer, { room, members, data, field, draft, write, submission, sent: latest, model,
            locating: !!jump?.replyId, answering: !!question }))),
      panel && h(React.Fragment, { key: taskVisit }, panel),
      !group && (details || tasks) && h(Overview, { room, data, overview, Automations, open, wide, toggle: toggleRow,
        hidden: !details || settings, close: closePanel, settings: () => { focusPanel.current = true; configure(true) } }),
      details && (group || settings) && h(Details, { room, data, members, edit, close: closePanel, noteDraft, setNoteDraft,
        inProgress: !!model.current.length || !!data.tasks?.some(active), back: !group && backToOverview }),
      modal?.kind === 'connectors' ? h(Connectors, { room: room.id, name: room.name, group, readOnly: data.readOnly,
        close: () => edit(undefined) }) :
      modal?.kind === 'automations' ? h(Automations, { owner: room.id, name: room.name, group, close: () => edit(undefined) }) :
      modal && h(Dialog, { modal, room, data, members, close: () => edit(undefined) }))
  }

  function merge(previous, page) {
    if (!previous?.cursor || !page.cursor) return page
    const prior = previous.draft
    function animate(message, running) {
      const same = prior?.sender === message.sender && message.text.startsWith(prior.text)
      return { ...message, reveal: reveal(message.text, same && prior, running) }
    }
    // The server may revise a redacted prefix. Replace only the draft and
    // reuse the rest of the page until a task, speaker or message changes.
    if (page.patch) return { ...previous, cursor: page.cursor, readOnly: page.readOnly, enabled: page.enabled,
      draft: animate(page.patch, true) }
    const last = previous.messages.at(-1)
    const messages = page.messages.map(m => {
      if (m.id === last?.id && last.reveal) return { ...m, reveal: last.reveal }
      if (m.id <= (last?.id ?? 0) || m.sender === 'user' || m.sender === 'reminder') return m
      return animate(m, false)
    })
    return { ...page, messages, draft: page.draft && animate(page.draft, true) }
  }

  function Panel({ page = 'list', room, renderFactorySlot, Automations, useRoomTasks, takeTask, renderApprovals }) {
    const chat = page === 'chat'
    const { data, error } = useView('cobot', { op: 'crew', action: chat ? 'chat' : 'list',
      ...(chat && { room, limit: 40 }) }, chat ? 2200 : 5000, chat ? merge : undefined)
    function fallback(contents) {
      return h(React.Fragment, null, h(Top, { title: label('list'), back: () => chat ? openCrew('list') : openCoBot() }),
        h('div', { className: 'ov-bot-crew-body' }, contents))
    }
    function content() {
      if (!data) return fallback(error ? h(Problem, { error }) : t('loading'))
      if (!data.enabled) return fallback(h('button', { type: 'button', onClick: () => openHub('assistant') }, t('cobotStart')))
      if (chat) {
        const item = find(data.groups, room) || find(data.bots, room)
        return item ? h(Chat, { key: room, room: item, data, Automations, useRoomTasks, takeTask, renderApprovals, render: renderFactorySlot }) : fallback(t('error.conflict'))
      }
      return h(Directory, { data })
    }
    return h('section', { className: 'ov-bot ov-bot-crew', lang: t('language'), 'aria-label': label('list') }, content())
  }
  return { Panel, Watch, Overview, useSidebar, Face, icon, Connectors, AssistantPermissions, CreateMenu, CreateDialog, BotMenu, BotSelection, RoomAction, CleanupDialog, tagKey, roomFilter, taskPreview }
}
