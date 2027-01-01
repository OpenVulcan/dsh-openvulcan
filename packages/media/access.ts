import { accountEnabled } from '../core/catalog.ts'
import { nativeMediaDefaults } from './selection.ts'
import type { Operation } from './manifest.ts'
import { join, relative, win32 } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { credentialKey, credentialRef, isCredentialRefName, normalizeApiKey } from '@deepseek-ai/dsh-credentials'
import * as fsApi from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-plan-mode'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-settings'
import type { Extension } from '../toolbox/index.ts'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'

export function mediaAccountEnabled(ctx: Context, id: string) {
  return accountEnabled(ctx.get?.('openvulcanControl')?.modelAccounts.get(), id)
}

export function mediaAccountChoice(ctx: Context, key: string) {
  return ctx.get?.('openvulcanControl')?.mediaAccountChoices?.get()[key] || undefined
}

export function mediaDefaults(ctx: Context) {
  const preferences = ctx.get?.('openvulcanControl')?.mediaPreferences.get() ?? {}
  const native = nativeMediaDefaults(ctx.settings.describe({ redactSecrets: true }), ctx.get?.('textToSpeech')?.snapshot().selected)
  return { ...native, transcribe: undefined,
    ...Object.fromEntries(Object.entries(preferences).filter(([, key]) => !!key)) }
}

export function preferredMedia(ctx: Context, action: Operation) {
  return mediaDefaults(ctx)[action]
}

export const openAIBaseURL = 'https://api.openai.com/v1'
const recordKey = credentialKey('llm-pi-ai', 'openai')
const nativeRef = 'OPENAI_API_KEY'

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// Read the same effective profile as the native provider. Never infer a route from a model name.
// 只读取原生供应商的生效配置，不从模型名推断线路。
export function openAIProfile(ctx: Context) {
  const routes = ctx.llm.listConfigurableProviders().filter(item => item.provider === 'openai')
  const [route] = routes
  if (routes.length !== 1 || !route || route.error !== undefined || route.declared !== false
    || !route.settingsNs || route.defaultBaseURL !== openAIBaseURL || route.baseURLEnv?.length
    || route.nativeAuth?.env.length !== 1 || route.nativeAuth.env[0] !== nativeRef) return
  const sections = ctx.settings.describe({ redactSecrets: true }).filter(item => item.ns === route.settingsNs)
  const [section] = sections
  if (sections.length !== 1 || !section || !object(section.value)) return
  let profile: unknown = section.value
  const path = route.settingsPath
  if (path.length) {
    if (path.length !== 2 || path[0] !== 'providers' || path[1] !== 'openai') return
    const providers = section.value.providers
    if (!object(providers)) return
    profile = Object.hasOwn(providers, 'openai') ? providers.openai : {}
  }
  if (!object(profile) || (profile.baseURL !== undefined && profile.baseURL !== openAIBaseURL
    && profile.baseURL !== openAIBaseURL + '/')) return
  if (profile.headers !== undefined && (!object(profile.headers) || Object.keys(profile.headers).length)) return
  if (profile.apiKeyEnv === undefined) return { explicit: false, ref: credentialRef(nativeRef) }
  if (typeof profile.apiKeyEnv !== 'string' || !isCredentialRefName(profile.apiKeyEnv)) return
  return { explicit: true, ref: credentialRef(profile.apiKeyEnv) }
}

// Presence checks must not load a grant or a key into the skill catalog path.
// 技能目录只查配置状态，不加载授权凭据或密钥。
export async function hasOpenAIKey(ctx: Context): Promise<boolean> {
  try {
    const source = mediaAccountEnabled(ctx, 'openai') && openAIProfile(ctx)
    if (!source) return false
    if (!source.explicit) {
      const record = await ctx.credentials.describeRecord(recordKey)
      if (record.configured) return record.kind === 'api-key'
    }
    return (await ctx.credentials.describe(source.ref)).configured
  } catch {
    return false
  }
}

export async function openAIKey(ctx: Context): Promise<string> {
  try {
    const source = mediaAccountEnabled(ctx, 'openai') && openAIProfile(ctx)
    if (source) {
      const record = source.explicit ? undefined : await ctx.credentials.readRecord(recordKey)
      const value = record === undefined ? (await ctx.credentials.resolve(source.ref))?.value
        : record.kind === 'api-key' ? record.key : undefined
      if (value !== undefined) {
        const key = normalizeApiKey(value)
        if (key.ok) return key.value
      }
    }
  } catch {
    // Credential backends may include private data in diagnostics. Never expose the original error.
    // 凭据后端的异常可能含敏感数据，不能透传。
  }
  throw new Error('A valid native OpenAI API key on the official endpoint without custom headers is required.')
}

function components(path: string) {
  const parts = path.split(/[\\/]/).filter(part => part !== '.')
  if (!parts.length || win32.isAbsolute(path) || /[:\0]/.test(path) || parts[0] === '~'
    || parts.some(part => !part || /[ .]$/.test(part) || /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))
    || /[\\/]\.$/.test(path)) throw new Error('Use a relative file path within the session working directory.')
  return parts
}

// Only the explicit portrait action can construct this sink. No filesystem or reference inputs.
// 头像设计使用独立内存输出，不能读写会话文件或接收参考图。
export class PortraitOutput {
  private data?: Uint8Array
  constructor(readonly signal: AbortSignal, readonly botKind: 'botMain' | 'botAgent') {}
  async read(): Promise<never> { throw new Error('Portraits cannot read files.') }
  async write(bytes: Uint8Array) {
    this.signal.throwIfAborted()
    if (this.data) throw new Error('Expected one portrait.')
    this.data = bytes
  }
  bytes() {
    if (!this.data) throw new Error('Missing portrait.')
    return this.data
  }
}

export type MediaExecution = ToolRunContext | PortraitOutput
export type ImageExtension = Omit<Extension, 'run'> & {
  run(params: Record<string, unknown>, exec: MediaExecution, check: () => void): Promise<unknown>
}

export async function imageFiles(ctx: Context, exec: MediaExecution, output?: string) {
  if (exec instanceof PortraitOutput) return { read: (_path: string, _limit: number) => exec.read(), write: (data: Uint8Array) => exec.write(data) }
  const { agent, host, signal } = exec
  if (!agent || host !== undefined) throw new Error('Media operations require a local agent session.')
  const { session } = agent
  const fs = ctx.fs
  const cwd = await ctx.workingDirectory.ensure(agent, signal)
  const policy = () => {
    signal.throwIfAborted()
    const plan = (agent.ctx?.get('planMode') ?? ctx.get('planMode'))?.get(agent)
    if (plan?.active || plan?.pending) throw new Error('Media operations are unavailable in plan mode.')
    const current = ctx.sandboxPolicy.resolve({ session, parent: exec.parent?.token })
    if (current.mode !== 'workspace-write' && current.mode !== 'danger-full-access') {
      throw new Error('The file sandbox does not allow image output.')
    }
    if (relative(current.workspaceRoot, cwd)) throw new Error('The session working directory changed.')
    return current
  }
  policy()
  if ((await fs.lstat(cwd, {}, signal))?.type !== 'directory') throw new Error('Invalid session working directory.')
  const root = await fs.resolve(cwd, { signal })
  const options = { cwd, signal }

  async function checked(path: string, writing: boolean) {
    const parts = components(path)
    let current = ''
    for (const [index, part] of parts.entries()) {
      current = join(current, part)
      const info = await fs.lstat(current, options, signal)
      if (info?.type === 'symlink') throw new Error('Image paths cannot contain symbolic links.')
      if (index !== parts.length - 1) {
        if (info && info.type !== 'directory') throw new Error('Invalid image directory.')
      } else if (writing ? info !== undefined : info?.type !== 'file') {
        throw new Error(writing ? 'The image output already exists.' : 'Expected a regular image file.')
      }
    }
    const target = await fs.resolve(current, options)
    if (!fs.contains(root, target) || target.targetKey === root.targetKey) {
      throw new Error('Image paths must stay within the session working directory.')
    }
    return target
  }

  const initial = output === undefined ? undefined : await checked(output, true)
  return {
    async read(path: string, maxBytes: number): Promise<Uint8Array> {
      policy()
      if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('Invalid image input byte limit.')
      const target = await checked(path, false)
      const before = await fs.stat(target, signal)
      if (before?.type !== 'file') throw new Error('Expected a regular image file.')
      const data = await fs.readBytes(target, signal, maxBytes)
      const after = await checked(path, false)
      if (target.targetKey !== after.targetKey || before.version !== (await fs.stat(after, signal))?.version) {
        throw new Error('The image input changed while being read.')
      }
      policy()
      return data
    },
    async write(data: Uint8Array): Promise<void> {
      if (output === undefined || initial === undefined) throw new Error('A media output path is required.')
      const target = await checked(output, true)
      if (target.targetKey !== initial.targetKey) throw new Error('The image output location changed.')
      // The create-mode API moved the atomic guard into options.expected.
      // 按宿主能力选择参数格式，始终原子拒绝覆盖，不在写入失败后重试。
      const expected = { kind: 'createIfAbsent' } as const
      const options = 'isFsCreateMode' in fsApi ? { createMode: 0o600, expected } : expected
      await fs.writeBytes(target, data, options as Parameters<typeof fs.writeBytes>[2], signal, policy())
    },
  }
}
