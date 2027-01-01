// One entry per rule. The host supplies the next occurrence and delivery
// history, even when the currently connected browser uses another time zone.
export function createAutomations({ React, h, t, icon, useView, useAction, Problem, date, explain }) {
  const { useRef, useState, useLayoutEffect } = React
  const l = (key, args) => t('auto.' + key, args)
  const button = (key, props, ...children) => h('button', {
    type: 'button', 'data-memory': 'auto-' + key, ...props,
  }, ...children)
  const option = (value, label) => h('option', { key: value, value }, label)
  const field = (key, control) => h('label', null, l(key), control)
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  // January 1, 2024 was a Monday, matching the host's 1–7 weekday numbering.
  const day = n => new Date(Date.UTC(2024, 0, n)).toLocaleDateString(t('language'), { weekday: 'short', timeZone: 'UTC' })
  const stamp = iso => iso && Number.isFinite(Date.parse(iso)) ? date(Date.parse(iso)) : '—'
  const fault = error => ['invalid_timing', 'schedule_conflict', 'schedule_unavailable', 'schedule_failed'].includes(error?.code)
    ? h('p', { role: 'alert' }, t('error.' + error.code)) : h(Problem, { error })

  function trigger(row, short = false) {
    const { kind, everySeconds: seconds, time, timeZone, weekdays, expression } = row
    if (kind === 'at' || kind === 'after') return l('at')
    if (kind === 'every' && seconds) {
      if (seconds === 3600) return l('hourly')
      if (!(seconds % 3600)) return l('hours', { count: seconds / 3600 })
      if (!(seconds % 60)) return l('minutes', { count: seconds / 60 })
      return l('seconds', { count: seconds })
    }
    if (time && (kind === 'daily' || weekdays?.length)) {
      const frequency = kind === 'daily' ? l('daily') : weekdays.join() === '1,2,3,4,5' ? l('weekday') :
        new Intl.ListFormat(t('language'), { style: 'short' }).format(weekdays.map(day))
      if (short && (!timeZone || timeZone === zone)) return frequency
      const clock = time.replace(/\.0+$/, '').replace(/^(\d\d:\d\d):00$/, '$1')
      return [frequency, clock, timeZone !== zone && timeZone]
        .filter(Boolean).join(' ')
    }
    return expression || l('custom')
  }

  function timing(form, kind) {
    if (kind === 'keep') return
    if (kind === 'at') {
      const at = new Date(form.get('at'))
      if (!(at > Date.now())) return null
      return { kind, at: at.toISOString() }
    }
    if (kind === 'every') return { kind, every_seconds: Number(form.get('interval')) * 60 }
    const clock = { time: form.get('time') + ':00', time_zone: zone }
    if (kind === 'daily') return { kind, daily: clock }
    const weekdays = kind === 'weekday' ? [1, 2, 3, 4, 5] : [Number(form.get('day'))]
    return { kind: 'weekly', weekly: { ...clock, weekdays } }
  }

  function Editor({ owner, group, original, close, disabled, restore, deleting }) {
    const { busy, error, run } = useAction()
    const [type, setType] = useState(restore ? 'heartbeat' : original?.type || 'reminder')
    const pulse = type === 'heartbeat'
    const briefing = owner === 'cobot' ? 'briefing' : 'task'
    const action = type === 'briefing' ? briefing : type
    const [kind, setKind] = useState(pulse ? 'every' : original ? 'keep' : 'daily')
    const [invalid, warn] = useState(false)
    const cancel = button('cancel', { onClick: close, disabled: busy, autoFocus: deleting }, t('cancel'))
    if (deleting) return h('div', { className: 'ov-bot-auto-remove', 'aria-busy': busy },
      h('strong', { dir:'auto' }, original.defaultTitle ? l('heartbeat') : original.title),
      h('p', null, l(pulse ? 'deleteHeartbeat' : 'deleteHint')),
      fault(error),
      h('div', { className: 'ov-bot-tools' }, cancel,
        button('confirm', { className: 'ov-bot-danger', disabled: disabled || busy, onClick: async () => {
          if (await run('cobot', { op: 'automations', action: 'delete', owner,
            id: original.id, updatedAt: original.updatedAt })) close()
        } }, l('confirm'))))
    async function submit(event) {
      event.preventDefault()
      if (busy || disabled) return
      const form = new FormData(event.currentTarget)
      const next = timing(form, kind)
      if (next === null) return warn(true)
      const target = original ? { action: 'update', id: original.id, updatedAt: original.updatedAt } : { action: 'create', type }
      const saved = await run('cobot', { op: 'automations', owner, ...target, timing: next,
        ...(!pulse && { title: form.get('title').trim(), text: form.get('text').trim() }) })
      if (saved) close()
    }
    const name = !pulse && field('name', h('input', { name: 'title', required: true, maxLength: 120, dir: 'auto',
      autoFocus: true, defaultValue: original?.title }))
    const prompt = !pulse && h(React.Fragment, null,
      field(action + 'Text', h('textarea', { name: 'text', required: true, maxLength: 4000, rows: 6,
        dir: 'auto', defaultValue: original?.text })), h('small', null, l(action + 'Hint')))
    return h('form', { className: 'ov-bot-auto-form', 'data-memory': 'auto-form', 'aria-busy': busy, onSubmit: submit,
      onChange: () => warn(false) },
      h('fieldset', { disabled: busy || disabled },
        pulse ? h('strong', null, !original || original.defaultTitle ? l('heartbeat') : original.title) :
          !group && field('action', h('select', { name: 'type', value: type, disabled: !!original,
            onChange: e => setType(e.target.value) }, option('reminder', l('reminder')), option('briefing', l(briefing)))),
        name,
        h('div', { className: 'ov-bot-auto-pair' },
          !pulse && field('trigger', h('select', { name: 'timing', value: kind, onChange: e => setKind(e.target.value) },
            original && option('keep', l('keep') + ' · ' + trigger(original)),
            ['at', 'every', 'daily', 'weekday', 'weekly'].map(value => option(value, l(value))))),
          kind === 'every' && field('interval', h('input', { type: 'number', name: 'interval', min: 1, autoFocus: pulse,
            required: true, defaultValue: Math.ceil((original?.everySeconds || 3600) / 60) })),
          kind === 'at' && field('time', h('input', { type: 'datetime-local', name: 'at', required: true })),
          kind === 'weekly' && field('day', h('select', { name: 'day', defaultValue: original?.weekdays?.[0] },
            [1, 2, 3, 4, 5, 6, 7].map(n => option(n, day(n))))),
          ['weekly', 'weekday', 'daily'].includes(kind) && field('time', h('input', { type: 'time', name: 'time',
            required: true, defaultValue: original?.time?.slice(0, 5) || '09:00' }))),
        !['keep', 'every'].includes(kind) && h('small', null, zone),
        pulse ? h('p', null, original && !original.defaultPrompt ? original.text : l('heartbeatHint')) : prompt),
      invalid ? fault({ code: 'invalid_timing' }) : fault(error),
      h('div', { className: 'ov-bot-tools' }, cancel,
        button('save', { type: 'submit', className: 'ov-bot-solid', disabled: busy || disabled }, t('save'))))
  }

  function History({ row }) {
    const { data, error } = useView('cobot', { op: 'automations', action: 'history', id: row.id, owner: row.owner }, 10000)
    if (!data) return error ? fault(error) : h('small', { role: 'status' }, t('loading'))
    // For model jobs the scheduler delivers a trigger, not the result.
    const task = row.type === 'briefing' || row.type === 'heartbeat'
    if (!data.records.length) return h('small', null, l(task ? 'noTriggers' : 'noHistory'))
    return h(React.Fragment, null, h('small', null, l(task ? 'triggerHistory' : 'history')),
      h('ol', null, data.records.map(({ scheduledAt, deliveredAt }, i) => h('li', { key: i },
        h('time', null, stamp(deliveredAt || scheduledAt)), l(deliveredAt ? task ? 'triggered' : 'delivered' : 'scheduled')))))
  }

  function Rule({ row, expanded, toggle, readOnly, edit, inline, single }) {
    const { owner, id, status, type, runId, executionActive, updatedAt } = row
    const { busy, error, run } = useAction()
    const paused = status === 'paused'
    const ended = status === 'ended'
    const running = !!(runId || executionActive)
    const once = row.kind === 'at' || row.kind === 'after'
    const title = row.defaultTitle ? l('heartbeat') : row.title
    const next = paused ? t('paused') : ended ? l('ended') : l('next') + ' ' + stamp(row.scheduledAt)
    const last = { completed: 'journal.complete', cancelled: 'cancelled', failed: 'failed', skipped: 'auto.skipped' }[row.lastStatus]
    const act = (action, args = { updatedAt }) => run('cobot', { op: 'automations', action, owner, id, ...args })
    const disabled = readOnly || busy
    const control = (key, glyph, label, onClick, locked = false) =>
      button(key, { disabled: disabled || locked, onClick, className: key === 'stop' || key === 'delete' ? 'ov-bot-danger' : undefined,
        ...(inline && { 'aria-label': label + ' · ' + title, title: label }) }, inline ? icon(glyph, 15) : label)
    const scheduled = status === 'active' && Number.isFinite(Date.parse(row.scheduledAt))
    const schedule = inline ? [
      trigger(row, single && scheduled && !running),
      once && !single && scheduled && shortTime(row.scheduledAt),
      !row.defaultTitle && l(type === 'briefing' && owner !== 'cobot' ? 'task' : type),
      paused ? t('paused') : ended && !running && l('ended'),
    ].filter(Boolean).join(' · ') : trigger(row) + ' · ' + next
    return h('article', { 'data-memory': 'auto-row', 'data-owner': owner, 'data-id': id, 'data-type': type,
      'aria-busy': busy },
      h('div', { className: 'ov-bot-auto-line' },
        button('expand', { className: 'ov-bot-auto-entry', 'aria-expanded': expanded,
          title: inline ? title + ' · ' + l(type === 'reminder' ? 'history' : 'triggerHistory') : title,
          onClick: toggle },
          icon(inline ? 'clock' : 'right', 15),
          h('span', null,
            h('strong', { dir: 'auto' }, title),
            h('small', null, running && h('span', { className: 'ov-bot-auto-live' }, t('running'), ' · '),
              schedule),
            !running && last && (!inline || expanded || row.lastStatus !== 'completed') &&
              h('small', { 'data-last-status': row.lastStatus },
                l('lastRun', { status: t(last) }), row.lastStatus === 'failed' && row.lastError &&
                  ' · ' + explain({ code: row.lastError })))),
        h('div', { className: 'ov-bot-auto-actions' },
          !readOnly && h(React.Fragment, null,
            !ended && control('edit', 'edit', inline ? l('editPlan') : t('edit'), () => edit({ original: row }), running),
            runId && control('stop', 'stop', l('stop'), () => act('stop', { runId })),
            !ended && (paused
              ? control('resume', 'play', l('resume'), () => act('resume'))
              : !once && control('pause', 'pause', running ? l('pauseNext') : t('center.pause'), () => act('pause'))),
            control('delete', 'trash', l('delete'), () => edit({ original: row, deleting: true }), running)))),
      fault(error),
      expanded && h('div', { className: 'ov-bot-auto-detail' },
        inline && !paused && !ended && h('small', null, next),
        h('p', null, row.defaultPrompt ? l('heartbeatHint') : row.text),
        !!row.apps?.length && h('div', { className: 'ov-bot-auto-apps' },
          row.apps.map(app => h('label', { key: app, className: 'ov-bot-switch-row' },
            h('span', null, l('app', { app: t('connectors.' + app) })),
            h('input', { type: 'checkbox', role: 'switch', 'data-memory': 'auto-app', 'data-app': app,
              checked: !row.mutedApps?.includes(app), disabled,
              onChange: e => act('checkApp', { app, enabled: e.target.checked }) }))),
          h('small', null, l('appHint'))),
        h(History, { row })))
  }

  function shortTime(iso) {
    const when = new Date(iso)
    const now = new Date()
    const language = t('language')
    const tomorrow = new Date(now)
    tomorrow.setDate(now.getDate() + 1)
    const day = when.toDateString()
    if (day === now.toDateString() || day === tomorrow.toDateString()) {
      const relative = new Intl.RelativeTimeFormat(language, { numeric: 'auto' })
      return relative.format(day === now.toDateString() ? 0 : 1, 'day') + ' ' +
        when.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' })
    }
    return when.toLocaleString(language, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
      ...(when.getFullYear() !== now.getFullYear() && { year: 'numeric' }) })
  }

  function summary(data, error, rows) {
    if (!data) return error ? explain(error) : t('loading')
    if (!data.enabled || !data.available) return data.enabled ? l('unavailable') : t('prefs.cobotOff')
    if (rows.some(row => row.runId || row.executionActive)) return t('running')
    const active = rows.filter(row => row.status === 'active')
    const next = active.filter(row => Number.isFinite(Date.parse(row.scheduledAt)))
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))[0]
    if (next) return shortTime(next.scheduledAt)
    if (active.length) return trigger(active[0])
    if (rows.some(row => row.status === 'paused')) return t('paused')
    return l(rows.length ? 'ended' : 'unset')
  }

  // Keep the editor outside the disclosure so its width and scroll position
  // are independent of the profile rail. Groups reuse their existing dialog.
  function Automations({ owner, name, group, close, readOnly: locked, Section }) {
    const surface = useRef()
    const panel = useRef()
    const inline = !!Section
    const [expanded, setExpanded] = useState(!inline)
    const [selected, expand] = useState()
    const [draft, edit] = useState()
    const { data, error } = useView('cobot', { op: 'automations', action: 'list', owner }, expanded ? 10000 : 60000)
    const rows = data?.rows.filter(row => row.owner === owner) || []
    if (expanded) rows.sort((a, b) => Number(a.status === 'ended') - Number(b.status === 'ended'))
    const readOnly = locked || data?.readOnly
    const canCreate = data?.enabled && data.available && !readOnly
    const emptyHint = group ? 'emptyRoom' : owner === 'cobot' ? 'emptyMain' : 'emptyBot'
    const original = draft?.original
    const current = original && rows.find(row => row.id === original.id)
    const editing = !!draft
    const showing = !inline || editing
    const stale = original && (!current || original.updatedAt !== current.updatedAt)
    const title = l(!editing ? 'title' : draft.deleting ? 'delete' : draft.restore ? 'restore' : original ? 'edit' : 'create')
    useLayoutEffect(() => {
      if (!showing) return
      const node = panel.current
      node.showModal()
      return () => node.close()
    }, [showing])
    useLayoutEffect(() => {
      if (inline && expanded) surface.current?.scrollIntoView({ block: 'nearest' })
    }, [inline, expanded, !!data])
    const dismiss = () => {
      if (!editing) close()
      else if (!panel.current.querySelector('[aria-busy=true]')) edit(undefined)
    }
    function content() {
      if (!data) return error ? fault(error) : h('small', { role: 'status' }, t('loading'))
      if (!data.enabled || !data.available) return h('p', null, data.enabled ? l('unavailable') : t('prefs.cobotOff'))
      return h(React.Fragment, null,
        readOnly && h('small', null, t('error.read_only')),
        !rows.length && (inline ? h('small', { className: 'ov-bot-auto-empty' }, l(canCreate ? emptyHint : 'empty')) :
          h('div', { className: 'ov-bot-empty' }, icon('clock', 28), h('h3', null, l('empty')),
            canCreate && h('p', null, l(emptyHint)))),
        rows.map(row => h(Rule, { key: row.id, row, inline, single: rows.length === 1, readOnly,
          expanded: selected === row.id, toggle: () => expand(selected === row.id ? undefined : row.id),
          edit })),
        inline && canCreate && button('new', { onClick: () => edit({}) }, icon('plus', 15), l('newPlan')),
        canCreate && data.heartbeatRemoved && button('restore', { onClick: () => edit({ restore: true }) },
          icon('clock', 15), l('restore')))
    }
    const dialog = showing && h('dialog', { className: 'ov-bot-auto-panel', ref: panel, 'aria-label': title + ' · ' + name,
      onKeyDown: e => {
        e.stopPropagation()
        if (e.key === 'Escape' && e.nativeEvent.isComposing) e.preventDefault()
      },
      onCancel: e => { e.preventDefault(); dismiss() },
      onClick: e => { if (!editing && e.target === panel.current) close() } },
      h('div', { className: 'ov-bot-automations', 'data-owner': owner },
        h('div', { className: 'ov-bot-room-bar' },
          h('h2', null, title, h('span', { dir: 'auto', title: name }, name)),
          canCreate && !editing && button('new', { className: 'ov-bot-solid', onClick: () => edit({}) }, icon('plus', 15), l('new')),
          button('close', { 'aria-label': t('log.close'), onClick: dismiss }, icon('close', 18))),
        h('div', { className: 'ov-bot-auto-scroll' }, editing ? h(React.Fragment, null,
          error ? fault(error) : stale ? fault({ code: 'schedule_conflict' }) : null,
          h(Editor, { owner, group, ...draft, close: () => edit(undefined),
            disabled: !canCreate || !!stale || !!(current?.executionActive || current?.runId ||
              (!draft.deleting && current?.status === 'ended')) })) : content())))
    if (!inline) return dialog
    return h(React.Fragment, null, h(Section, { id: 'automations', icon: 'clock', title: l('title'), onExpand: setExpanded,
      summary: editing ? l('editing') : summary(data, error, rows) },
      expanded && h('div', { className: 'ov-bot-automations ov-bot-auto-inline', ref: surface, 'data-owner': owner,
        role: 'group', 'aria-label': l('title') + ' · ' + name }, content())), dialog)
  }
  Automations.Inline = React.memo(Automations)
  return Automations
}
