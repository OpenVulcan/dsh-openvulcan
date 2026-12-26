export const en = {
  nav: 'OpenVulcan',
  title: 'Model management',
  intro: 'Choose which models appear in the Harness model picker. Changes apply to this profile.',
  local: 'Offline',
  enabled: 'enabled',
  echo: 'Replies with your latest message.',
  count: 'Counts Unicode characters in your latest message.',
  note: 'These test models run locally without an API key. Select one in the chat composer to try it.',
  retry: 'Reload',
  loading: 'Loading models…',
  readonly: 'This profile is read-only.',
}

export type Translate = (key: keyof typeof en) => string

export const modelDescriptions: Readonly<Record<string, keyof typeof en>> = {
  'openvulcan-mock/echo': 'echo',
  'openvulcan-mock/count': 'count',
}

export const zh: typeof en = {
  nav: 'OpenVulcan',
  title: '模型管理',
  intro: '选择在 Harness 原生模型列表中显示的模型。修改仅对当前配置生效。',
  local: '本地模拟',
  enabled: '已启用',
  echo: '原样返回你最近输入的文字。',
  count: '统计最近一条消息的 Unicode 字符数。',
  note: '模拟模型在本机运行，无需 API 密钥。启用后可在对话输入框的模型选择器中试用。',
  retry: '重新加载',
  loading: '正在加载模型…',
  readonly: '当前配置为只读。',
}
