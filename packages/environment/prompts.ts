import { randomUUID } from 'node:crypto'
import { alias, limits, type Prompt, type Scope } from './contracts.ts'
import { change, check, note, object, variableName, type Location, type Row, type EnvironmentStore } from './store.ts'

interface Pending {
  info: Prompt
  attached: boolean
  saving: boolean
  valid(): boolean
  finish(status: 'Saved' | 'Declined'): void
}

export class Prompts {
  private live = new Map<string, Pending>()

  poll(session: string) {
    const item = this.live.get(session)
    if (item) item.attached = true
    return item?.info ?? null
  }

  request(at: Location, args: Record<string, unknown>, signal: AbortSignal, writable: () => boolean) {
    const reason = note(args.reason, limits.reason)
    check(reason && !this.live.has(at.session) && Array.isArray(args.variables)
      && args.variables.length && args.variables.length <= limits.batch)
    const names = new Set<string>()
    const fields = args.variables.map(item => {
      check(object(item) && Object.keys(item).every(key => key === 'name' || key === 'description'))
      const name = variableName(item.name)
      check(!names.has(alias(name)))
      names.add(alias(name))
      return { name, description: note(item.description ?? '') }
    })
    const info = { ...at, reason, fields, id: randomUUID() }
    signal.throwIfAborted()
    return new Promise<'Saved' | 'Declined'>(resolve => {
      const finish = (status: 'Saved' | 'Declined') => {
        if (this.live.get(at.session)?.info !== info) return
        this.live.delete(at.session)
        signal.removeEventListener('abort', cancel)
        clearTimeout(timer)
        clearTimeout(attach)
        resolve(status)
      }
      const cancel = () => finish('Declined')
      const timer = setTimeout(cancel, 5 * 60_000)
      // Allow a newly opened session to attach. Headless runs cannot answer.
      // 给刚打开的会话留出连接时间，无界面任务无需等待完整的填写时限。
      const attach = setTimeout(() => { if (!this.live.get(at.session)?.attached) cancel() }, 10_000)
      attach.unref()
      timer.unref()
      signal.addEventListener('abort', cancel, { once: true })
      this.live.set(at.session, { info, attached: false, saving: false, finish,
        valid: () => this.live.get(at.session)?.info === info && !signal.aborted && writable() })
    })
  }

  async answer(store: EnvironmentStore, args: Record<string, unknown>) {
    check(typeof args.session === 'string')
    const item = this.live.get(args.session)
    check(item && item.info.id === args.id && !item.saving)
    if (args.action === 'decline') return item.finish('Declined')
    const { fields, session, workspace } = item.info
    const values = args.values
    check(args.action === 'submit' && Array.isArray(values) && values.length > 0 && values.length <= fields.length)
    item.saving = true
    try {
      await store.update(undefined, (rows: Row[]) => {
        check(item.valid())
        const submitted = new Set<string>()
        for (const entry of values) {
          check(object(entry))
          const field = fields.find(f => f.name === entry.name)
          check(field && !submitted.has(field.name))
          submitted.add(field.name)
          const scope = entry.scope as Scope
          const target = scope === 'session' ? session : scope === 'workspace' ? workspace : scope === 'global' ? '' : undefined
          check(target !== undefined)
          // Only the settings editor may replace an existing entry.
          // AI 发起的填写请求只能新增，避免覆盖同名配置。
          change(rows, { scope, target }, { ...field, value: entry.value, secret: true, inject: entry.inject }, 'create')
        }
      })
      item.finish('Saved')
    } finally {
      item.saving = false
    }
  }

  close() {
    for (const item of this.live.values()) item.finish('Declined')
  }
}
