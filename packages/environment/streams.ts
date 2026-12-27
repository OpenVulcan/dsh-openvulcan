import { AsyncLocalStorage } from 'node:async_hooks'
import { Transform, type Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessCollect, SubprocessHandle, SubprocessOutputReader, SubprocessSpawnSpec,
  SubprocessTerminalHandle, SubprocessTerminalSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { compileSecrets } from './redaction.ts'

type Rules = ReturnType<typeof compileSecrets>
type Pipe = 'stdout' | 'stderr'
type Failure = (error: unknown, label: string) => void
type Collector = SubprocessOutputReader & { push(chunk: Buffer): void; seal(): void }

// Only the local provider exports this optional public subpath.
// 仅本地执行器提供这个可选的公开模块。
export interface OutputAPI {
  OutputCollector: new (maxBytes: number, label: string,
    spill?: { maxBytes: number; dir: string; onFailure: Failure }) => Collector
  prepareManagedProcessBinding(): { spillDir: string; onSpillFailure: Failure }
}

export async function localOutput(): Promise<OutputAPI> {
  const id = '@deepseek-ai/dsh-subprocess-local/output'
  const api: OutputAPI = await import(id)
  if (typeof api.OutputCollector !== 'function' || typeof api.prepareManagedProcessBinding !== 'function') {
    throw new Error('Local output collectors unavailable.')
  }
  return api
}

function collect(pipe: Readable, dest: Collector, rules: Rules, interrupted: () => boolean) {
  const filter = rules()
  let sealed = false
  const push = (chunk: Buffer) => { if (chunk.length) dest.push(chunk) }
  const write = (chunk: Buffer) => push(filter.push(chunk))
  const finish = () => {
    if (sealed) return
    sealed = true
    pipe.off('data', write)
    push(filter.end(pipe.readableEnded && !interrupted()))
    dest.seal()
    if (!pipe.destroyed) pipe.destroy()
  }
  pipe.once('end', finish)
  pipe.once('close', finish)
  pipe.once('error', finish)
  pipe.on('data', write)
  return finish
}

function launch(spec: SubprocessSpawnSpec, spawn: (s: SubprocessSpawnSpec) => SubprocessHandle,
  { rules, variables }: Capture, api: OutputAPI): SubprocessHandle {
  const { stdout, stderr } = spec.stdio
  // Never add values to a disposition we cannot filter.
  // 未纳入流式过滤的输出模式不得注入变量。
  if (typeof stdout !== 'object' || typeof stderr !== 'object') return spawn(spec)
  const { spillDir, onSpillFailure } = api.prepareManagedProcessBinding()
  const create = (label: Pipe, mode: SubprocessCollect) => new api.OutputCollector(mode.maxBytes, label,
    mode.spill && { maxBytes: mode.spill.maxBytes, dir: spillDir, onFailure: onSpillFailure })
  const collected = { stdout: create('stdout', stdout), stderr: create('stderr', stderr) }
  // Ask for pipes before spawning. No original collector can spill unfiltered bytes.
  // 启动前指定管道，避免宿主原始收集器抢先写入临时文件。
  const handle = spawn({ ...spec, env: { ...spec.env, ...variables }, stdio: { ...spec.stdio, stdout: 'pipe', stderr: 'pipe' } })
  if (!handle.stdout || !handle.stderr) {
    handle.terminate()
    void handle.done.catch(() => {})
    throw new Error('Missing local output pipe.')
  }
  let stopped = false
  const interrupted = () => stopped || !!spec.signal?.aborted
  const out = collect(handle.stdout, collected.stdout, rules, interrupted)
  const err = collect(handle.stderr, collected.stderr, rules, interrupted)
  return {
    stdin: handle.stdin, control: handle.control, stdout: undefined, stderr: undefined, collected,
    done: handle.done.finally(() => { out(); err() }),
    terminate() { stopped = true; return handle.terminate() },
    waitForExit: signal => handle.waitForExit(signal),
  }
}

function terminal(handle: SubprocessTerminalHandle, rules: Rules, signal?: AbortSignal): SubprocessTerminalHandle {
  let stopped = false
  const filter = rules()
  const output = new Transform({
    transform(chunk: Buffer, _, done) { done(null, filter.push(chunk)) },
    flush(done) { done(null, filter.end(!stopped && !signal?.aborted)) },
  })
  handle.output.once('error', error => output.destroy(error))
  handle.output.once('close', () => { if (!handle.output.readableEnded) output.destroy() })
  output.once('close', () => { if (!handle.output.destroyed) handle.output.destroy() })
  handle.output.pipe(output)
  return {
    pid: handle.pid, output, done: handle.done, write: data => handle.write(data),
    resize: (cols, rows) => handle.resize(cols, rows), inspectForeground: () => handle.inspectForeground(),
    inspectActivity: () => handle.inspectActivity(), signalForeground: signal => handle.signalForeground(signal),
    terminate() { stopped = true; return handle.terminate() },
  }
}

interface Capture { session: string; rules: Rules; variables: Record<string, string> }

// The RC1 runtime has no pre-collection hook. Only decorate this service instance,
// preserving its receiver and any later decoration on unload. Never patch prototypes.
// RC1 没有收集前事件。只包装此服务实例，卸载时保留后装的包装，不修改原型。
export function guardStreams(runtime: Context['subprocess'], api: OutputAPI) {
  const scope = new AsyncLocalStorage<Capture>()
  const previous = runtime.spawn
  const previousTerminal = runtime.spawnTerminal
  const descriptors = ['spawn', 'spawnTerminal'].map(name => Object.getOwnPropertyDescriptor(runtime, name))
  if (!Object.isExtensible(runtime) || descriptors.some(d => d && !d.configurable)) {
    throw new Error('Subprocess service does not support scoped stream protection.')
  }
  let active = true
  function current(env?: NodeJS.ProcessEnv) {
    const capture = active && scope.getStore()
    return capture && env?.DSH_SHELL === '1' && env.DSH_SESSION_ID === capture.session ? capture : undefined
  }
  function spawn(this: typeof runtime, spec: SubprocessSpawnSpec) {
    const capture = current(spec.env)
    if (!capture) return previous.call(this, spec)
    return launch(spec, s => previous.call(this, s), capture, api)
  }
  async function spawnTerminal(this: typeof runtime, spec: SubprocessTerminalSpawnSpec) {
    const capture = spec.env?.DSH_PTY_SESSION_ID && current(spec.env)
    if (!capture) return previousTerminal.call(this, spec)
    const handle = await previousTerminal.call(this, { ...spec, env: { ...spec.env, ...capture.variables } })
    return terminal(handle, capture.rules, spec.signal)
  }
  const hooks = { spawn, spawnTerminal }
  function close() {
    active = false
    scope.disable()
    for (const [index, [name, hook]] of Object.entries(hooks).entries()) {
      if (Object.getOwnPropertyDescriptor(runtime, name)?.value !== hook) continue
      const descriptor = descriptors[index]
      if (descriptor) Object.defineProperty(runtime, name, descriptor)
      else Reflect.deleteProperty(runtime, name)
    }
  }
  try {
    for (const [name, value] of Object.entries(hooks)) {
      Object.defineProperty(runtime, name, { value, configurable: true, writable: true })
    }
  } catch (error) { close(); throw error }
  return {
    run<T>(session: string, secrets: string[], next: () => T, variables: Record<string, string> = {}) {
      if (!active || (!secrets.length && !Object.keys(variables).length)) return next()
      return scope.run({ session, rules: compileSecrets(secrets), variables }, next)
    },
    close,
  }
}
