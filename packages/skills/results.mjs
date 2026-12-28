import { createResultStore } from '@openvulcan/vulcan-skills/core'
export { inlineBytes } from '@openvulcan/vulcan-skills/core'

export const output = {
  schema: {},
  render(_args, value) {
    return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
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
