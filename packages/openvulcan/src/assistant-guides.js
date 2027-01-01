// Match only the completed host catalog. Never copy guide bodies, credentials or resource paths.
// 只投影已注册的目录，不复制指引正文、凭据或资源路径。
export function assistantGuides(rows, guides, tools) {
  return rows.flatMap(row => {
    if (!row.enabled || row.error) return []
    const guide = guides.get(row.guide)
    const direct = row.tools.filter(t => t.effective === 'explicit' && tools.has(t.name))
    const invocable = !!guide?.candidate.invocation.modelInvocable
    if (!invocable && !direct.length) return []
    return [{
      id: 'vulcan:' + row.id,
      name: guide?.candidate.name ?? row.id,
      description: row.description,
      version: guide?.candidate.locator ?? tools.get(direct[0].name).digest,
      ...(!invocable && { direct: true }),
    }]
  })
}
