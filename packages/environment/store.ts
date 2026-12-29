import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { join } from 'node:path'
import { withFileLock } from '@deepseek-ai/dsh-atomic-write'
import { credentialKey, credentialRef, type CredentialProvider, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { alias, limits, namePattern, reservedName, same, type Target, type Variable } from './contracts.ts'

export const storeKey = credentialKey('openvulcan-environment', 'variables')
type Storage = Pick<CredentialProvider, 'readRecord' | 'modifyRecord' | 'set' | 'unset' | 'resolve'>
export interface Row extends Variable { value: string }
export interface Location { session: string; workspace?: string }
export interface State { revision: string; rows: Row[] }
type Stored = State & { pending?: string[] }
const ownedRef = (ref: unknown): ref is string => typeof ref === 'string' && /^OV_ENV_[A-F0-9]{32}$/.test(ref)
const links = (items: Row[]) => new Map(items.flatMap(r => r.mcp ? [[r.mcp, r.value] as const] : []))
export const object = (o: unknown): o is Record<string, unknown> => !!o && typeof o === 'object' && !Array.isArray(o)
export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid environment operation.')
}

const acceptedName = new RegExp('^' + namePattern + '$')
export function variableName(input: unknown) {
  check(typeof input === 'string' && input.length <= limits.name && acceptedName.test(input) && !reservedName(input))
  return input
}

export function note(input: unknown, max: number = limits.description) {
  check(typeof input === 'string' && input.length <= max && !input.includes('\0'))
  return input.trim()
}

export function targetOf(o: Record<string, unknown>): Target {
  const { scope, target } = o
  check(typeof target === 'string' && (scope === 'global' ? target === ''
    : (scope === 'workspace' || scope === 'session') && !!target))
  return { scope: scope as Target['scope'], target }
}

function validValue(input: unknown): string {
  check(typeof input === 'string' && input.length && input.length <= limits.value && !input.includes('\0'))
  return input
}

function rowFrom(raw: unknown): Row {
  check(object(raw) && typeof raw.secret === 'boolean')
  const binding = targetOf(raw)
  const { mcp, inject } = raw
  check(inject === undefined || typeof inject === 'boolean')
  check(mcp === undefined || (binding.scope === 'global' && ownedRef(mcp)))
  return { ...binding, name: variableName(raw.name), description: note(raw.description), secret: raw.secret,
    value: validValue(raw.value), ...(inject ? { inject } : {}), ...(mcp ? { mcp } : {}) }
}

function decode(record: CredentialRecord | undefined): Stored {
  if (!record) return { revision: '', rows: [] }
  check(record.kind === 'grant' && object(record.payload))
  const { version, revision, rows, pending } = record.payload
  check(version === 1 && typeof revision === 'string' && Array.isArray(rows) && (revision || !rows.length))
  check(pending === undefined || (Array.isArray(pending) && pending.length && pending.every(ownedRef)))
  const decoded = rows.map(rowFrom)
  check(links(decoded).size === decoded.filter(r => r.mcp).length)
  return { revision, rows: decoded, pending }
}

export function metadata({ value, ...row }: Row): Variable {
  return row.secret ? row : { ...row, value, shell: alias(row.name) }
}

export function applicable(row: Target, at: Location) {
  return row.scope === 'global' || row.target === (row.scope === 'workspace' ? at.workspace : at.session)
}

export function effective(rows: Row[], at: Location) {
  const result = new Map<string, Row>()
  for (const scope of ['global', 'workspace', 'session']) {
    for (const row of rows) if (row.scope === scope && applicable(row, at)) result.set(alias(row.name), row)
  }
  return [...result.values()]
}

export function change(rows: Row[], target: Target, values: Record<string, unknown>, action: 'save' | 'delete' | 'create') {
  const name = variableName(values.name)
  const index = rows.findIndex(r => same(target, r) && alias(r.name) === alias(name))
  const old = rows[index]
  if (action === 'delete') {
    check(old)
    rows.splice(index, 1)
    return
  }
  check(action === 'create' ? !old : old)
  check(typeof values.secret === 'boolean')
  check(values.inject === undefined || typeof values.inject === 'boolean')
  const secret = old?.secret || values.secret
  const value = values.value === undefined && old?.secret ? old.value : validValue(values.value)
  const row: Row = { ...target, name: old?.name ?? name, secret, value, description: note(values.description ?? '') }
  if (values.inject === true) row.inject = true
  if (values.publish === true) {
    check(target.scope === 'global')
    row.mcp = old?.mcp ?? 'OV_ENV_' + randomUUID().replaceAll('-', '').toUpperCase()
  }
  if (old) rows[index] = row
  else rows.push(row)
}

export function setSession(rows: Row[], at: Location, values: Record<string, unknown>) {
  const name = variableName(values.name)
  const target = { scope: 'session', target: at.session } as const
  const matches = rows.filter(row => applicable(row, at) && alias(row.name) === alias(name))
  // The model must not replace or shadow a user-authorized process variable.
  // 不允许模型改写或遮蔽用户已授权注入的变量。
  check(!matches.some(r => r.secret || r.inject))
  const exists = matches.some(r => same(r, target))
  if (values.value === undefined && !exists) return
  change(rows, target, { name, secret: false, value: values.value, description: values.description },
    values.value === undefined ? 'delete' : exists ? 'save' : 'create')
}

// Keep the committed rows authoritative until all MCP writes finish. Recovery
// only needs the affected IDs, including new references absent from those rows.
// 引用全部落盘后才替换变量记录。中断恢复只需登记受影响的引用 ID，包括尚未提交的新引用。
export class EnvironmentStore {
  private tail = Promise.resolve()
  private closed = false
  private snapshot: State = { revision: '', rows: [] }
  private readonly home = resolveDshHome()
  constructor(private storage: Storage, private onChange: (rows: Row[]) => void) {}

  private async queue<T>(work: () => Promise<T>) {
    const pending = this.tail.then(() => {
      check(!this.closed)
      return work()
    })
    this.tail = pending.then(() => {}, () => {})
    return pending
  }

  get rows() { return this.snapshot.rows }

  private publish(next: State) {
    if (!this.closed && next.revision !== this.snapshot.revision) {
      this.snapshot = next
      this.onChange(next.rows)
    }
    return next
  }

  private async locked<T>(work: () => Promise<T>) {
    const dir = join(this.home, 'openvulcan')
    await mkdir(dir, { recursive: true, mode: 0o700 })
    return withFileLock(join(dir, 'environment'), work)
  }

  private commit(before: Stored, next: Stored) {
    return this.storage.modifyRecord(storeKey, async current => {
      const saved = decode(current)
      check(saved.revision === before.revision && JSON.stringify(saved.pending) === JSON.stringify(before.pending))
      return { kind: 'grant', payload: { version: 1, revision: next.revision, rows: next.rows.map(r => ({ ...r })),
        ...(next.pending ? { pending: next.pending } : {}) } }
    })
  }

  private write(ref: string, value?: string) {
    check(ownedRef(ref))
    return value === undefined ? this.storage.unset(credentialRef(ref)) : this.storage.set(credentialRef(ref), value)
  }

  private async current() {
    // Refresh under the host lock without writing. Reference operations cannot
    // acquire the same lock inside the callback.
    // 返回 undefined 让宿主在写锁内重读但不写入。引用操作必须留在回调之外。
    const state = decode(await this.storage.modifyRecord(storeKey, async () => undefined))
    const { revision, rows, pending } = state
    const refs = links(rows)
    for (const ref of pending ?? []) if (!refs.has(ref)) await this.write(ref)
    for (const [ref, value] of refs) if (await this.drift(ref, value)) await this.write(ref, value)
    if (pending) await this.commit(state, { revision, rows })
    return { revision, rows }
  }

  private async drift(ref: string, value: string) {
    const actual = await this.storage.resolve(credentialRef(ref))
    return actual?.source !== 'file' || actual.value !== value
  }

  private async load() {
    try { return decode(await this.storage.readRecord(storeKey)) }
    catch (error) {
      this.publish({ revision: '', rows: [] })
      throw error
    }
  }

  read() {
    return this.queue(async () => {
      const saved = await this.load()
      const recover = () => this.locked(async () => this.publish(await this.current()))
      if (saved.pending) return recover()
      for (const [ref, value] of links(saved.rows)) if (await this.drift(ref, value)) return recover()
      return this.publish({ revision: saved.revision, rows: saved.rows })
    })
  }

  update(revision: string | undefined, edit: (rows: Row[]) => void) {
    return this.queue(() => this.locked(async () => {
      const before = await this.current()
      check(revision === undefined || revision === before.revision)
      const rows = before.rows.map(r => ({ ...r }))
      edit(rows)
      const next = { revision: randomUUID(), rows }
      const prev = links(before.rows)
      const after = links(rows)
      const changed = [...new Set([...prev.keys(), ...after.keys()])].filter(ref => prev.get(ref) !== after.get(ref))
      const prepared = changed.length ? { ...before, pending: changed } : before
      if (changed.length) await this.commit(before, prepared)
      try {
        for (const ref of changed) await this.write(ref, after.get(ref))
        await this.commit(prepared, next)
      } catch (error) {
        if (changed.length) await this.current()
        throw error
      }
      return this.publish(next)
    }))
  }

  async dispose() {
    this.closed = true
    await this.tail
    this.snapshot = { revision: '', rows: [] }
  }
}
