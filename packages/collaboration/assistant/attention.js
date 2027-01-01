export const foldedKey = 'openvulcan.assistant.folded'
export function isWatching(active, doc) {
  return !!active && doc.visibilityState === 'visible' && doc.hasFocus()
}

// The server assigns a strictly increasing publication time. Baseline the first
// snapshot and never replay muted, previously read or newly re-authorized items.
// 首份快照只确定起点，聚焦、恢复权限或重新挂载都不重放旧通知。
export function attention() {
  let last
  return (data, watching, notify) => {
    if (!data?.enabled) { last = undefined; return }
    const after = last
    last = Math.max(last ?? 0, data.latest ?? 0)
    for (const item of [data.notification, data.reminder, data.reply]) {
      if (!item) continue
      last = Math.max(last, item.at)
      if (!watching && after !== undefined && item.at > after) notify(item.kind)
    }
  }
}
