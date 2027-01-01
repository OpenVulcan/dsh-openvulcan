// Keep the draft and its submission together across React remounts, scoped to one connection.
// 草稿与提交状态随连接和房间保存，切换窗口不解锁，重连后旧回执不得清空新草稿。
const empty = { draft: { text: '', files: [], images: [] } }

export function createDrafts() {
  const rooms = new Map()
  const listeners = new Set()
  const read = room => rooms.get(room) ?? empty
  const notify = () => { for (const listener of listeners) listener() }
  function set(room, state) {
    if (state) rooms.set(room, state)
    else rooms.delete(room)
    notify()
  }
  function write(room, draft) {
    const { pending } = read(room)
    const filled = draft.text || draft.files.length || draft.images.length || draft.taskId || draft.reference || draft.announceOnly
    set(room, filled || pending ? { draft, pending } : undefined)
  }
  async function send(room, draft, invoke) {
    const state = read(room)
    if (state === empty || state.draft !== draft || state.pending) return false
    const requestId = state.requestId ?? crypto.randomUUID()
    const pending = { requestId, draft }
    set(room, { draft, pending })
    let error
    try {
      await invoke(requestId)
    } catch (reason) {
      error = reason || new Error('not_sent')
    }
    const current = read(room)
    if (current.pending !== pending) return false
    if (current.draft !== draft) set(room, { draft: current.draft })
    else set(room, error ? { draft, requestId, error } : undefined)
    return !error
  }
  return {
    read, write, send,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    remove(room) { set(room) },
    reset() { rooms.clear(); notify() },
  }
}
