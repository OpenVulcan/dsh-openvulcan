import type { Credential, CredentialStore } from '@earendil-works/pi-ai'
import { credentialKey, credentialKeyId, credentialKeyScope, type CredentialProvider, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import { randomUUID } from 'node:crypto'
import { object } from '../provider-chatgpt/protocol.ts'
import { planId } from '../provider-chatgpt/contracts.ts'
import { platformKey } from './deepseek.ts'
import { studioId, studioWorkspace } from './studio.ts'
import { accountPrefix, originalScope, platformId, type AccountSource } from './contracts.ts'

type Store = Pick<CredentialProvider, 'listRecords' | 'readRecord' | 'deleteRecord' | 'modifyRecord'>

export interface Profile {
  unnamed?: true
  workspaceId?: string
  id: string
  provider: string
  label: string
  binding: string
}

const scope = 'openvulcan-accounts'
const key = (id: string) => credentialKey(scope, id)
export const planKey = (id: string) => credentialKey('openvulcan-chatgpt', id)

export function label(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 48 || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new Error('Invalid account name.')
  }
  return value.trim()
}

function saved(id: string, record: CredentialRecord | undefined) {
  if (!id.startsWith(accountPrefix) || record?.kind !== 'grant' || !object(record.payload)) throw new Error('Missing account.')
  const { version, provider, binding, name, auth } = record.payload
  if (version !== 1 || typeof provider !== 'string' || !provider || typeof binding !== 'string' ||
    (auth !== undefined && (!object(auth) || (auth.type !== 'api_key' && auth.type !== 'oauth')))) throw new Error('Invalid account.')
  const workspace = provider === studioId ? { workspaceId: studioWorkspace(record.payload.workspaceId) } : {}
  const unnamed = record.payload.unnamed === true ? { unnamed: true as const } : {}
  return { profile: { id, provider, binding, label: label(name), ...workspace, ...unnamed }, auth: auth as Credential | undefined, listing: record.payload.listing }
}

function pack(row: Profile, auth?: Credential, listing?: unknown): CredentialRecord {
  return { kind: 'grant', payload: { version: 1, name: row.label, provider: row.provider, binding: row.binding,
    ...(row.unnamed && { unnamed: true }),
    ...(row.provider === studioId && { workspaceId: studioWorkspace(row.workspaceId) }),
    ...(listing !== undefined && { listing: JSON.parse(JSON.stringify(listing)) }),
    ...(auth && { auth: JSON.parse(JSON.stringify(auth)) }) } }
}

// The native route remains the account identity. Keep its name separate from
// both the host's grant and the additional accounts that register adapters.
// 原有账号仍以原生线路为标识。名称单独保存，不复制登录凭据，也不创建第二条模型线路。
export async function setOriginalName(store: Store, source: AccountSource, value: unknown) {
  const id = credentialKey(originalScope, source.id)
  if (value === null) {
    await store.deleteRecord(id)
    return undefined
  }
  const name = label(value)
  await store.modifyRecord(id, async () => ({
    kind: 'grant', payload: { version: 1, binding: source.binding, name },
  }))
  return name
}

export async function accountRecords(store: Store, sources: (AccountSource & { legacyBinding?: string })[]) {
  const rows: Profile[] = []
  const names = new Map<string, string>()
  const native = new Set<string>()
  for (const item of await store.listRecords()) {
    const owner = credentialKeyScope(item.key)
    if (owner === 'llm-pi-ai') native.add(credentialKeyId(item.key))
    if (owner !== scope && owner !== originalScope) continue
    const id = credentialKeyId(item.key)
    const record = await store.readRecord(item.key)
    if (!record) continue
    if (owner === scope) {
      const { profile, auth } = saved(id, record)
      // Ignore legacy placeholders. A disconnected plan still has a registration record.
      // 略过旧版未完成登录的空记录，已断开的套餐账号仍保留注册记录。
      if (profile.provider === planId) {
        if (!await store.readRecord(planKey(id))) continue
      } else if (profile.provider === platformId) {
        if (!await store.readRecord(platformKey(id))) continue
      } else if (!auth) continue
      const source = sources.find(s => s.id === profile.provider)
      rows.push(source?.legacyBinding && source.legacyBinding === profile.binding ? { ...profile, binding: source.binding } : profile)
      continue
    }
    const source = sources.find(source => source.id === id)
    if (source && record.kind === 'grant' && object(record.payload)
      && record.payload.version === 1 && (record.payload.binding === source.binding ||
        (source.legacyBinding && record.payload.binding === source.legacyBinding))) {
      names.set(id, label(record.payload.name))
    }
  }
  return { rows, names, native }
}

export function newProfile(provider: string, binding: string, name: unknown): Profile {
  return { id: accountPrefix + randomUUID(), provider, binding, label: label(name) }
}

export function add(store: Store, provider: string, binding: string, name: unknown, auth?: Credential) {
  return saveNew(store, newProfile(provider, binding, name), auth)
}

export async function saveNew(store: Store, row: Profile, auth?: Credential, signal?: AbortSignal) {
  if (row.provider === planId) {
    const record = await store.readRecord(planKey(row.id))
    if (record?.kind !== 'grant' || !object(record.payload) || !object(record.payload.grant)) throw new Error('Missing ChatGPT grant.')
  } else if (row.provider === platformId) {
    if ((await store.readRecord(platformKey(row.id)))?.kind !== 'grant') throw new Error('Missing DeepSeek grant.')
  } else if (!auth) throw new Error('Provider requires credentials.')
  await store.modifyRecord(key(row.id), async prior => {
    signal?.throwIfAborted()
    if (prior) throw new Error('Account already exists.')
    return pack(row, auth)
  })
  return row
}

export async function rename(store: Store, row: Profile, name: unknown, unnamed = false) {
  const next = { ...row, label: label(name) }
  if (unnamed) next.unnamed = true
  else delete next.unnamed
  await store.modifyRecord(key(row.id), async prior => {
    const { auth, listing } = saved(row.id, prior)
    return pack(next, auth, listing)
  })
  return next
}

// Renaming keeps the directory. Credential replacement and sign-out discard it.
// 改名保留目录，替换凭据和退出登录时清除目录。
export async function accountListing(store: Store, row: Profile, legacyBinding?: string) {
  const id = key(row.id)
  const snapshot = saved(row.id, await store.readRecord(id))
  if (snapshot.profile.provider !== row.provider ||
      (snapshot.profile.binding !== row.binding && snapshot.profile.binding !== legacyBinding)) throw new Error('Account changed.')
  return { auth: snapshot.auth, listing: snapshot.listing, async save(listing: unknown) {
    await store.modifyRecord(id, async record => {
      const current = saved(row.id, record)
      if (current.profile.binding !== snapshot.profile.binding || current.profile.provider !== row.provider ||
          JSON.stringify(current.auth) !== JSON.stringify(snapshot.auth) ||
          JSON.stringify(current.listing) !== JSON.stringify(snapshot.listing)) throw new Error('Account changed.')
      return pack(current.profile, current.auth, listing)
    })
  } }
}

export async function remove(store: Store, id: string) {
  await store.deleteRecord(key(id))
}

// Each grant has a dedicated credential record. Login and token rotation share
// its lock, and a late refresh cannot recreate an account that was removed.
// 每个账号独立持有凭据。登录与刷新共用凭据锁，删除后迟到的刷新不可重建记录。
export function isolated(store: Store, row: Profile): CredentialStore {
  function check(id: string) {
    if (id !== row.id) throw new Error('Account route mismatch.')
  }
  return {
    list: async () => [],
    async read(id) {
      check(id)
      return saved(id, await store.readRecord(key(id))).auth
    },
    async modify(id, mutate) {
      check(id)
      const record = await store.modifyRecord(key(id), async prior => {
        const { auth, profile } = saved(id, prior)
        const next = await mutate(auth)
        return next ? pack(profile, next) : undefined
      })
      return saved(id, record).auth
    },
    async delete(id) {
      check(id)
      await store.modifyRecord(key(id), async prior => pack(saved(id, prior).profile))
    },
  }
}
