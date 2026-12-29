export const studioId = 'modelstudio'
export const studioPath = '/compatible-mode/v1'
export const workspacePattern = /^ws-[a-z0-9]{1,60}$/

export function studioWorkspace(value: unknown) {
  if (typeof value !== 'string' || !workspacePattern.test(value)) throw new Error('Invalid Model Studio workspace ID.')
  return value
}

// Only a workspace label can vary. Never accept account-supplied URLs for a managed key.
// 业务空间仅决定首个域名标签，托管密钥不接受用户指定的 URL。
export function studioOrigin(workspace: unknown) {
  return 'https://' + studioWorkspace(workspace) + '.cn-beijing.maas.aliyuncs.com'
}
