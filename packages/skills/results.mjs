import { createResultStore } from 'vulcanskills/core'
export { inlineBytes } from 'vulcanskills/core'

// The pipeline snapshots output JSON, but retains the call arguments.
// 仅转发宿主实际生成的附件，不能将脚本自行构造的 JSON 当作附件引用。
const callImages = new WeakMap()
export function forwardImages(args, blocks) {
  const images = blocks.filter(block => block.type === 'image')
  if (images.length) callImages.set(args, images)
}

export const output = {
  schema: {},
  render(args, value) {
    return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }, ...(callImages.get(args) ?? [])]
  },
}

export function skillResults(ctx) {
  // Keep only handles. DSH owns file permissions, retention and the original locator.
  // 只保留句柄，文件权限、保留期和原始路径均由 DSH 管理。
  const results = createResultStore(({ sessionId, toolName, callId, text, format }) => {
    const store = ctx.get('spillStore')
    if (!store) throw new Error('Cannot preserve a large skill result without the DSH session spill store.')
    return store.saveText({ owner: { sessionId }, source: { kind: 'tool', toolName, callId, label: 'result' },
      suggestedName: toolName + '.' + format, content: text })
  })
  const context = exec => ({ sessionId: exec.agent?.session.header.id, signal: exec.signal, callId: exec.callId })
  return {
    retain: (value, exec, name) => results.retain(value, context(exec), name),
    tool: { ...results.tool, output, execute: (args, exec) => results.tool.execute(args, context(exec)) },
  }
}
