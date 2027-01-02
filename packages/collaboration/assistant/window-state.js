const key = 'openvulcan.bots.window.v1'
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

// Nested controls own Escape first. The floating frame itself is a non-modal dialog.
// 嵌套控件优先处理 Esc，浮窗自身的 dialog 角色不拦截内部面板。
export function consumeEscape(event, close) {
  if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent?.isComposing ||
      event.keyCode === 229 || event.target.closest('dialog,[role=dialog]:not(.ov-bots-window),[role=menu],[role=listbox],[aria-haspopup][aria-expanded=true],.ov-bot-hub-dialog,[aria-modal=true]')) return
  event.preventDefault()
  event.stopPropagation()
  close()
}

// Persist window preferences only. Never restore a chat or a preview onto the desktop at startup.
// 只保存窗口偏好。启动时不自动展示聊天或预览。
export function windowState(storage) {
  const listeners = new Set()
  let saved
  try { saved = JSON.parse(storage().getItem(key)) } catch { /* Session only */ }
  const box = saved?.box
  let state = {
    mode: 'hidden', maximized: false, unread: false, top: saved?.top === true,
    hideOnClose: saved?.hideOnClose === true,
    box: box && [box.left,box.top,box.width,box.height].every(Number.isFinite) ? box : undefined,
    mini: Number.isFinite(saved?.mini?.top) ? { left: !!saved.mini.left, top: saved.mini.top } : undefined,
  }
  function set(changes) {
    if (Object.entries(changes).every(([k,v]) => state[k] === v)) return
    state = { ...state, ...changes }
    if ('box' in changes || 'mini' in changes || 'top' in changes || 'hideOnClose' in changes) {
      const { top, box, mini, hideOnClose } = state
      try { storage().setItem(key, JSON.stringify({ top, box, mini, hideOnClose })) } catch { /* Session only */ }
    }
    for (const notify of listeners) notify()
  }
  return {
    get: () => state, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    set, open: () => set({ mode: 'full' }), hide: () => set({ mode: 'hidden' }),
    minimize: () => set({ mode: 'mini' }),
    close: () => set({ mode: state.hideOnClose ? 'hidden' : 'mini' }),
  }
}

export function fitBox(area, box, maximized = false) {
  if (maximized) return { ...area }
  const width = clamp(box?.width ?? 1050, Math.min(380, area.width), area.width)
  const height = clamp(box?.height ?? 714, Math.min(360, area.height), area.height)
  return {
    width, height,
    left: clamp(box?.left ?? Math.round((area.width - width) / 2) + area.left, area.left, area.left + area.width - width),
    top: clamp(box?.top ?? Math.round((area.height - height) / 2) + area.top, area.top, area.top + area.height - height),
  }
}

export function resizeBox(area, box, edge, dx, dy) {
  if (!edge) return fitBox(area, { ...box, left: box.left + dx, top: box.top + dy })
  const min = fitBox(area, { ...box, width: 0, height: 0 })
  const right = box.left + box.width, bottom = box.top + box.height
  const left = edge.includes('w') ? clamp(box.left + dx, area.left, right - min.width) : box.left
  const top = edge.includes('n') ? clamp(box.top + dy, area.top, bottom - min.height) : box.top
  const end = edge.includes('e') ? clamp(right + dx, left + min.width, area.left + area.width) : right
  const base = edge.includes('s') ? clamp(bottom + dy, top + min.height, area.top + area.height) : bottom
  return { left, top, width: end - left, height: base - top }
}

export function miniBox(area, size, mini) {
  return { left: area.left + (mini?.left ? 0 : Math.max(0, area.width - size.width)),
    top: clamp(mini?.top ?? Infinity, area.top, area.top + area.height - size.height) }
}

// Task lists and chat links use the same outcome. Keep legacy statuses when no receipt exists.
// 概览与聊天链接共用交付结果，旧任务没有回执时沿用原状态。
export function receiptLabel(projects) {
  if (projects.some(p => p.status === 'failed')) return 'failed'
  const outcomes = projects.filter(p => p.status === 'ended').map(p => p.receipt?.outcome)
  const reason = ['blocked', 'needs_input', 'partial', 'unverified'].find(key => outcomes.includes(key))
  if (reason) return 'work.' + reason
  if (outcomes.length) return 'center.unverified'
}

// Keep only names, approved status and navigation targets in the minimized view.
// 小窗只展示助手身份和授权后的状态，不使用会话正文或任务内容。
export function dockStatus(data, unread, selected) {
  if (!data?.enabled) return { status: data ? 'paused' : 'connecting', rows: [] }
  const waiting = data.waitingCount || Number(data.mood === 'waiting')
  const last = [data.reply, data.notification, data.reminder].filter(Boolean).sort((a,b) => b.at - a.at)[0]
  const failed = unread && ['replyFailed','failed'].includes(last?.kind)
  const active = data.activeCount || Number(['working','thinking','speaking'].includes(data.mood))
  const main = waiting ? 'waiting' : failed ? 'failed' : active ? 'running' : unread ? 'unread' : 'idle'
  const rows = [{ room:'cobot', name:data.nickname, status:main, count:waiting || active,
    at:data.preview?.at, taskCount:data.activeCount,
    detail:waiting ? 'review' : failed ? 'check' : active ? data.activity || 'working' : undefined }]
  for (const item of data.crew?.recent ?? []) {
    const { room, bots, group, at, attentionCount, taskState, activeCount, running } = item
    const busy = running || taskState === 'running' || taskState === 'resuming'
    // Empty crew rooms use the creation time for sidebar sorting, not an interaction time.
    // 空会话用创建时间排序，不把它显示为最近互动。
    rows.push({ room, name:group?.name || bots?.[0]?.name, bots, group, at:item.text || item.imageCount ? at : undefined,
      taskState, reviewReason:item.reviewReason, taskCount:activeCount,
      status:attentionCount ? 'waiting' : busy ? 'running' : item.unread ? 'unread' : 'idle',
      count:attentionCount || activeCount || Number(busy), detail: running ? 'writing' : undefined })
  }
  const priority = {waiting:0, failed:1, running:2, unread:3, idle:4}
  rows.sort((a,b) => priority[a.status]-priority[b.status] || Number(b.room===selected)-Number(a.room===selected) || (b.at||0)-(a.at||0))
  const { status } = rows[0]
  const count = ['running','waiting'].includes(status) ? rows.reduce((n,row)=>n+(row.status===status ? row.count : 0),0) : 0
  return { status, count, rows }
}

// Narrow the edge nearest the target before drawing the rest of the surface into it.
// 收缩靠近迷你窗的一端，再把其余部分吸入实际落点。
export function funnel(from, to) {
  const x = to.left + to.width / 2, y = to.top + to.height / 2
  const lower = y > from.top + from.height / 2
  const along = clamp((x - from.left) / from.width, .08, .92)
  const dx = x - (from.left + from.width * along)
  const dy = y - (from.top + (lower ? from.height : 0))
  return [0, .37, .72, 1].map((offset,i) => {
    const neck = [1, .54, .21, .12][i], k = offset * offset
    const head = 100 * along * (1 - neck), tail = head + 100 * neck
    const points = [0, .28, .66, 1].flatMap((s,j) => {
      const w = s * s, y = (lower ? s : 1 - s) * 100
      return [[head * w, y, j], [100 - (100 - tail) * w, y, 7-j]]
    }).sort((a,b) => a[2]-b[2]).map(([x,y]) => x+'% '+y+'%')
    return { offset, transformOrigin: (along*100)+'% '+(lower ? '100%' : '0%'),
      transform: 'translate('+dx*offset+'px,'+dy*offset+'px) scale('+(1-.89*k)+','+(1-.945*k)+')',
      clipPath:'polygon('+points.join(',')+')', opacity:i === 3 ? 0 : 1 }
  })
}
