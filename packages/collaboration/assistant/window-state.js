const key = 'openvulcan.bots.window.v1'
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

// Persist geometry only. Never restore a chat or a preview onto the desktop at startup.
// 只保存几何位置。启动时不自动展示聊天或预览。
export function windowState(storage) {
  const listeners = new Set()
  let saved
  try { saved = JSON.parse(storage().getItem(key)) } catch { /* Session only */ }
  const box = saved?.box
  let state = {
    mode: 'hidden', maximized: false, unread: false, top: saved?.top === true,
    box: box && [box.left,box.top,box.width,box.height].every(Number.isFinite) ? box : undefined,
    mini: Number.isFinite(saved?.mini?.top) ? { left: !!saved.mini.left, top: saved.mini.top } : undefined,
  }
  function set(changes) {
    if (Object.entries(changes).every(([k,v]) => state[k] === v)) return
    state = { ...state, ...changes }
    if ('box' in changes || 'mini' in changes || 'top' in changes) {
      const { top, box, mini } = state
      try { storage().setItem(key, JSON.stringify({ top, box, mini })) } catch { /* Session only */ }
    }
    for (const notify of listeners) notify()
  }
  return {
    get: () => state, subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    set, open: () => set({ mode: 'full' }), hide: () => set({ mode: 'hidden' }),
    minimize: () => set({ mode: 'mini' }),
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

export function dockStatus(data, unread) {
  if (!data) return { status: 'connecting' }
  if (!data.enabled) return { status: 'paused' }
  const crew = data.crew?.recent?.filter(item => item.running) ?? []
  const count = (data.activeCount ?? 0) + crew.length
  const waiting = data.waitingCount || data.mood === 'waiting'
  const failed = unread && (data.reply?.kind === 'replyFailed' || data.notification?.kind === 'failed')
  const busy = count > 0 || ['working','thinking','speaking'].includes(data.mood)
  const status = waiting ? 'waiting' : failed ? 'failed' : busy ? 'running' : unread ? 'unread' : 'idle'
  return { status, busy: status === 'running', count: waiting ? data.waitingCount : count,
    detail: waiting ? 'review' : failed ? 'check' : busy ? data.activity || 'working' : undefined }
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
