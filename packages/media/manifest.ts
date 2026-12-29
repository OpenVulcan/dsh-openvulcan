// A profile can add routes, never replace signed documents or select a network origin.
// 用户清单仅增加独立线路，不能改写签名文档或指定凭据发送到哪个域名。
export const operations = ['image_gen', 'video_gen', 'audio_gen', 'music_gen', 'model_3d', 'vision', 'video_read', 'audio_read',
  'search', 'fetch', 'speech', 'transcribe'] as const
export type Operation = typeof operations[number]
export const fileTypes = {
  glb: 'model/gltf-binary',
  png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp',
  mp3: 'audio/mpeg', wav: 'audio/wav', mp4: 'video/mp4', webm: 'video/webm',
} as const
export type FileType = keyof typeof fileTypes
type Scalar = string | number | boolean
type Template = Scalar | Template[] | { [key: string]: Template }
export interface Rule {
  id: string
  provider: string
  account: string
  action: Operation
  model: string
  name: string
  protocol: 'json' | 'multipart'
  auth: 'bearer' | 'x-api-key' | 'api-key'
  path: string
  body: Record<string, Template>
  options?: Record<string, Scalar[]>
  file?: { format: FileType; encoding: 'base64' | 'data-url' | 'binary' }
  poll?: { job: string; path: string; state: string; done: string; failed: string[] }
  result: { type: 'text' | 'json' | 'base64' | 'url' | 'binary'; field?: string; format?: FileType }
  usdPerCall?: number
}
export interface Manifest { version: 1; routes: Rule[] }
export interface Target { provider: string; account: string; name: string; label: string; origin: string; basePath: string }
export interface LocalInfo { manifest: Manifest; targets: Target[]; revision: number }
export type Delta = { insert: string[]; replace: string[]; remove: string[]; digest: string }

export function example(target?: Target, action: Operation = 'image_gen'): Rule {
  const base = {
    id: 'my-' + action.replaceAll('_', '-'), provider: target?.provider ?? 'my-provider',
    account: target?.account ?? 'my-provider', model: action + '-model-id', name: action,
    action, auth: 'bearer', protocol: 'json',
  } as const
  switch (action) {
    case 'search':
    case 'fetch': return { ...base, path: action, body: { [action === 'search' ? 'query' : 'url']: '$prompt' },
      result: { type: 'json' } }
    case 'image_gen': return { ...base, path: 'images/generations',
      body: { model: '$model', prompt: '$prompt', size: '$option.size', response_format: 'b64_json' },
      options: { size: ['1024x1024', '1536x1024'] },
      result: { type: 'base64', field: 'data.0.b64_json', format: 'png' } }
    case 'video_gen': return { ...base, path: 'videos', body: { model: '$model', prompt: '$prompt' },
      poll: { job: 'id', path: 'videos/{id}', state: 'status', done: 'completed', failed: ['failed', 'cancelled'] },
      result: { type: 'url', field: 'url', format: 'mp4' } }
    case 'audio_gen':
    case 'music_gen': return { ...base, path: action === 'music_gen' ? 'music' : 'audio/generations',
      body: { model: '$model', prompt: '$prompt' },
      result: { type: 'url', field: 'url', format: 'mp3' } }
    case 'model_3d': return { ...base, path: 'models/generations', body: { model: '$model', prompt: '$prompt' },
      result: { type: 'url', field: 'url', format: 'glb' } }
    case 'speech': return { ...base, path: 'audio/speech', body: { model: '$model', input: '$prompt', voice: '$option.voice' },
      options: { voice: ['default'] }, result: { type: 'binary', format: 'mp3' } }
    case 'transcribe': return { ...base, path: 'audio/transcriptions', protocol: 'multipart',
      body: { model: '$model', file: '$file' }, file: { format: 'wav', encoding: 'binary' },
      result: { type: 'text', field: 'text' } }
    case 'vision': return { ...base, path: 'chat/completions', file: { format: 'jpg', encoding: 'data-url' },
      body: { model: '$model', messages: [{ role: 'user', content: [
        { type: 'text', text: '$prompt' }, { type: 'image_url', image_url: { url: '$file' } },
      ] }] }, result: { type: 'text', field: 'choices.0.message.content' } }
    case 'video_read':
    case 'audio_read': return { ...base, path: 'analyze', body: { model: '$model', input: '$file', prompt: '$prompt' },
      file: { format: action === 'video_read' ? 'mp4' : 'wav', encoding: 'base64' }, result: { type: 'text', field: 'text' } }
  }
}

const unsafe = /^(?:__proto__|prototype|constructor)$|authorization|password|secret|cookie|api[-_]?key|access[-_]?token|credentials?|bearer/i
function check(valid: unknown, field: string): asserts valid {
  if (!valid) throw new Error('Invalid media manifest field: ' + field)
}
function plain(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function shape(value: unknown, keys: string[], field: string) {
  check(plain(value) && Object.keys(value).every(k => keys.includes(k)), field)
}
function token(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(value) && !unsafe.test(value)
}
function literal(value: unknown) {
  return typeof value === 'boolean' || Number.isFinite(value) ||
    typeof value === 'string' && value.length <= 128 && !/[\x00-\x1f$]|:\/\/|^(?:sk-|Bearer )/i.test(value)
}
function selector(value: unknown) {
  return typeof value === 'string' && value.length <= 180 && value.split('.').every(part =>
    /^[a-zA-Z0-9_-]+$/.test(part) && !unsafe.test(part))
}
function path(value: string) {
  return typeof value === 'string' && value.length <= 256 && value.split('/').every(segment =>
    /^[a-zA-Z0-9_-][a-zA-Z0-9:._-]*$/.test(segment))
}

function validate(rule: Rule) {
  shape(rule, ['id', 'provider', 'account', 'action', 'model', 'name', 'protocol', 'auth', 'path', 'body',
    'options', 'file', 'poll', 'result', 'usdPerCall'], 'route')
  check(token(rule.id) && token(rule.provider) && token(rule.account), 'id/provider/account')
  check(typeof rule.model === 'string' && rule.model.length <= 180 && rule.model.split('/').every(token), 'model')
  check(literal(rule.name) && typeof rule.name === 'string' && rule.name.trim(), 'name')
  check(operations.includes(rule.action), 'action')
  check(['json', 'multipart'].includes(rule.protocol) && ['bearer', 'x-api-key', 'api-key'].includes(rule.auth), 'protocol/auth')
  check(path(rule.path), 'path')
  check(rule.usdPerCall === undefined || Number.isFinite(rule.usdPerCall) && rule.usdPerCall >= 0, 'usdPerCall')
  if (rule.options !== undefined) {
    check(plain(rule.options) && Object.keys(rule.options).length <= 16, 'options')
    for (const [key, values] of Object.entries(rule.options)) {
      check(token(key) && Array.isArray(values) && values.length && values.length <= 64 && values.every(literal), 'options')
    }
  }
  const input = rule.file
  if (input !== undefined) {
    shape(input, ['encoding', 'format'], 'file')
    check(Object.hasOwn(fileTypes, input.format) && ['binary', 'data-url', 'base64'].includes(input.encoding)
      && (input.encoding !== 'binary' || rule.protocol === 'multipart'), 'file.encoding')
  }
  if (['vision', 'audio_read', 'video_read', 'transcribe'].includes(rule.action)) {
    const media = rule.action === 'vision' ? 'image' : rule.action === 'video_read' ? 'video' : 'audio'
    check(input && fileTypes[input.format].startsWith(media + '/'), 'file.format')
  }
  const required = new Set(['$prompt', ...Object.keys(rule.options ?? {}).map(k => '$option.' + k)])
  if (input) required.add('$file')
  if (['transcribe', 'audio_read', 'video_read', 'vision'].includes(rule.action)) required.delete('$prompt')
  const allowed = new Set([...required, '$prompt', '$model'])
  let files = 0
  function visit(value: Template, depth: number) {
    check(depth <= 8 && (rule.protocol === 'json' || depth <= 1), 'body.depth')
    if (typeof value === 'string' && value.startsWith('$')) {
      check(allowed.has(value), 'body.variable')
      if (value === '$file') files++
      required.delete(value)
    } else if (Array.isArray(value)) value.forEach(v => visit(v, depth + 1))
    else if (plain(value)) {
      for (const [key, v] of Object.entries(value)) {
        check(token(key), 'body.key')
        visit(v, depth + 1)
      }
    } else check(literal(value), 'body.literal')
  }
  check(plain(rule.body), 'body')
  visit(rule.body, 0)
  check(files <= 1 && !required.size, 'body.missingVariables')
  const poll = rule.poll
  if (poll !== undefined) {
    shape(poll, ['job', 'path', 'state', 'done', 'failed'], 'poll')
    check(selector(poll.job) && selector(poll.state) && token(poll.done) && Array.isArray(poll.failed) &&
      poll.failed.length && poll.failed.every(token) && !poll.failed.includes(poll.done), 'poll.state')
    check(typeof poll.path === 'string' && poll.path.includes('{id}') && path(poll.path.replace('{id}', 'job')), 'poll.path')
  }
  const result = rule.result
  shape(result, ['type', 'field', 'format'], 'result')
  check(['text', 'json', 'base64', 'url', 'binary'].includes(result.type), 'result.type')
  check(result.type === 'binary' ? !poll && result.field === undefined
    : selector(result.field) || result.type === 'json' && result.field === undefined, 'result.field')
  const output = rule.action === 'image_gen' ? 'image' : rule.action === 'video_gen' ? 'video' :
    ['speech', 'audio_gen', 'music_gen'].includes(rule.action) ? 'audio' : rule.action === 'model_3d' ? 'model' : undefined
  check(output ? result.format && Object.hasOwn(fileTypes, result.format) &&
    fileTypes[result.format].startsWith(output + '/') && ['base64', 'url', 'binary'].includes(result.type)
    : !result.format && ['text', 'json'].includes(result.type), 'result.format')
}

export function parseManifest(data: unknown): Manifest {
  shape(data, ['version', 'routes'], 'document')
  const doc = data as Manifest
  check(doc.version === 1 && Array.isArray(doc.routes) && doc.routes.length <= 128 &&
    JSON.stringify(data).length <= 128 * 1024, 'version/routes')
  const ids = new Set<string>()
  for (const route of doc.routes) {
    validate(route)
    check(!ids.has(route.id), 'duplicate id')
    ids.add(route.id)
  }
  return doc
}
