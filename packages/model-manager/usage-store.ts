import { originalScope, usagePath, type Quota, type AccountUsageSpec as UsageSpec } from '../accounts/contracts.ts'
import type { DirectoryRemote } from '../harness/directory.ts'

interface Snapshot {
  pending?: boolean
  data?: Quota
  error?: 'usageFailed' | 'usageAuth' | 'qwenNotLinked' | 'qwenExpired' | 'qwenNoPlan'
  next?: number
}
const empty: Snapshot = {}

// The Step API returns integer strings that may exceed Number.MAX_SAFE_INTEGER.
// Step 额度为整数字符串，可能超过安全整数范围。仅在展示时按百万取两位小数。
export function stepPlanCounts(w: Quota['windows'][number]) {
  if (w.unit !== 'credits' || w.amount === undefined || w.total === undefined) return
  const million = 1_000_000n
  const total = BigInt(w.total)
  if (total < million) return
  function format(value: bigint) {
    const unit = million / 100n
    const rounded = (value + unit / 2n) / unit
    if (value > 0n && !rounded) return '<0.01M'
    const fraction = String(rounded % 100n).padStart(2, '0').replace(/0+$/, '')
    return String(rounded / 100n) + (fraction ? '.' + fraction : '') + 'M'
  }
  return format(BigInt(w.amount)) + '/' + format(total)
}

// One ledger per client lifetime. A response cannot replace a new credential's
// snapshot even if cancellation reaches the connection after the server replies.
// 同一客户端的设置和会话共用请求。凭据发生变化后，迟到的响应不能覆盖新账号的快照。
export class UsageStore {
  private rows = new Map<string, { state: Snapshot; controller?: AbortController; namespace?: string }>()
  private listeners = new Set<() => void>()
  private revision = 0
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  generation = () => this.revision
  snapshot = (key: string) => this.rows.get(key)?.state ?? empty
  private notify() { for (const listener of this.listeners) listener() }
  attach(remote: DirectoryRemote) {
    const clear = (namespace?: string) => {
      for (const [key, row] of this.rows) {
        if (namespace !== undefined && namespace !== row.namespace) continue
        row.controller?.abort()
        this.rows.delete(key)
      }
      this.revision++
      this.notify()
    }
    const off = [
      remote.$on('credentials/record-updated', (key?: string) => {
        if (typeof key !== 'string' || !key.startsWith(originalScope + '/')) clear()
      }),
      remote.$on('credentials/reference-updated', () => clear()),
      remote.$on('settings/document-updated', ns => {
        if ([...this.rows.values()].some(row => row.namespace === ns)) clear(ns)
      }),
      remote.$on('llm/adapters-updated', () => { this.revision++; this.notify() }),
      remote.$on('llm/models-updated', () => { this.revision++; this.notify() }),
    ]
    return () => { off.forEach(stop => stop()); this.listeners.clear(); clear() }
  }
  async load(key: string, id: string, spec: UsageSpec, namespace?: string, force = false) {
    const old = this.snapshot(key)
    if (old.pending || (!force && old.next && old.next > Date.now())) return
    const controller = new AbortController()
    this.rows.set(key, { state: { pending: true, data: old.data }, controller, namespace })
    this.notify()
    let state: Snapshot
    try {
      const response = await fetch(usagePath, { method: 'POST', redirect: 'error', cache: 'no-store',
        headers: { 'X-OpenVulcan': '1', 'X-OpenVulcan-Account': id }, signal: controller.signal })
      if (response.ok) state = { data: await response.json() as Quota }
      else if (spec.protocol === 'qianwen-personal') {
        state = { error: response.status === 401 ? 'qwenNotLinked' : response.status === 403 ? 'qwenExpired'
          : response.status === 422 ? 'qwenNoPlan' : 'usageFailed' }
      } else state = { error: response.status === 401 ? 'usageAuth' : 'usageFailed' }
    } catch { state = { error: 'usageFailed' } }
    if (controller.signal.aborted) return
    const next = Date.now() + spec.refreshSeconds * 1000
    this.rows.set(key, { state: { ...state, next }, namespace })
    this.notify()
  }
}

const decimals = { useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 } as const
const cents = new Intl.NumberFormat('en-US', decimals)
const truncated = new Intl.NumberFormat('en-US', { ...decimals, roundingMode: 'trunc' } as const)

// Format the decimal string directly. DSH truncates positive wallet balances and shows sub-cent amounts.
// 直接格式化十进制字符串。DSH 充值余额正数截断，不足一分单独提示。
export function money(amount: string, wallet = false) {
  const value = Number(amount)
  if (wallet && value !== 0 && Math.abs(value) < .01) return value < 0 ? '-0.01' : '<0.01'
  const format = wallet && value > 0 ? truncated : cents
  const text = format.format(amount as `${number}`)
  return text === '-0.00' ? '0.00' : text
}

export function walletLabel(wallets: Quota['balances']) {
  return wallets?.map(b => money(b.amount, true) + ' ' + b.currency).join(' · ')
}

export function windowFor(data: Quota, spec: UsageSpec, model: string) {
  if (spec.bar === 'balance') return
  const windows = 'bucket' in spec && spec.bucket && spec.bar !== 'model'
    ? data.windows.filter(w => w.name === spec.bucket) : data.windows
  if (spec.bar === 'model') {
    const matches = windows.filter(w => w.name.toLowerCase() === model.toLowerCase())
    const group = matches.length ? matches : windows.filter(w => w.name === spec.bucket)
    return tightest(group)
  }
  if (spec.bar === 'tightest') return tightest(windows)
  return windows[0]
}

function tightest(windows: Quota['windows']) {
  const active = windows.filter(w => w.available !== false)
  return active.filter(w => w.remaining !== undefined)
    .sort((a, b) => a.remaining! - b.remaining!)[0] ?? active[0] ?? windows[0]
}
