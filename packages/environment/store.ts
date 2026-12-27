import { randomUUID } from 'node:crypto'
import { credentialKey, credentialRef, type CredentialProvider, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { alias, limits, namePattern, reservedName, same, type Target, type Variable } from './contracts.ts'

export const storeKey = credentialKey('openvulcan-environment', 'variables')
type Storage = Pick<CredentialProvider, 'readRecord' | 'modifyRecord' | 'set' | 'unset'>
export interface Row extends Variable { value: string }
export interface Location { session: string; workspace?: string }
export interface State { revision: string; rows: Row[] }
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
  check(mcp === undefined || (binding.scope === 'global' && typeof mcp === 'string' && /^OV_ENV_[A-F0-9]{32}$/.test(mcp)))
  return { ...binding, name: variableName(raw.name), description: note(raw.description), secret: raw.secret,
    value: validValue(raw.value), ...(inject ? { inject } : {}), ...(mcp ? { mcp } : {}) }
}

function decode(record: CredentialRecord | undefined): State {
  if (!record) return { revision: '', rows: [] }
  check(record.kind === 'grant' && object(record.payload))
  const { version, revision, rows } = record.payload
  check(version === 1 && typeof revision === 'string' && revision && Array.isArray(rows))
  return { revision, rows: rows.map(rowFrom) }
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

// Use the host's serialized record mutation for the entire request. The MCP
// reference seam has a separate lock, so never call it inside modifyRecord.
// 一批变量一次提交。MCP 引用与记录共享宿主写锁，不能在记录回调内再次加锁。
export class EnvironmentStore {
  private tail = Promise.resolve()
  private closed = false
  private snapshot: State = { revision: '', rows: [] }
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

  private async load() {
    try { return decode(await this.storage.readRecord(storeKey)) }
    catch (error) {
      this.publish({ revision: '', rows: [] })
      throw error
    }
  }

  read() {
    return this.queue(async () => this.publish(await this.load()))
  }

  update(revision: string | undefined, edit: (rows: Row[]) => void) {
    return this.queue(async () => {
      const before = await this.load()
      check(revision === undefined || revision === before.revision)
      const rows = before.rows.map(r => ({ ...r }))
      edit(rows)
      const next = { revision: randomUUID(), rows }
      const links = (items: Row[]) => new Map(items.flatMap(r => r.mcp ? [[r.mcp, r.value] as const] : []))
      const prev = links(before.rows)
      const after = links(rows)
      const changed: string[] = []
      const write = (ref: string, value?: string) => value === undefined
        ? this.storage.unset(credentialRef(ref)) : this.storage.set(credentialRef(ref), value)
      try {
        for (const ref of new Set([...prev.keys(), ...after.keys()])) {
          if (prev.get(ref) === after.get(ref)) continue
          await write(ref, after.get(ref))
          changed.push(ref)
        }
        await this.storage.modifyRecord(storeKey, async current => {
          check(decode(current).revision === before.revision)
          return { kind: 'grant', payload: { version: 1, revision: next.revision, rows: rows.map(r => ({ ...r })) } }
        })
      } catch (error) {
        if (changed.length) {
          const latest = links(decode(await this.storage.readRecord(storeKey)).rows)
          for (const ref of changed) await write(ref, latest.get(ref))
        }
        throw error
      }
      return this.publish(next)
    })
  }

  async dispose() {
    this.closed = true
    await this.tail
    this.snapshot = { revision: '', rows: [] }
  }
}
