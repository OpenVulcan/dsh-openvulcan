import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { credentialKey, type CredentialKey, type CredentialProvider, type CredentialRecord } from '@deepseek-ai/dsh-credentials'
import type { Provider } from '@earendil-works/pi-ai'
import { localAuth, ProviderLogin } from '../packages/accounts/login.ts'
import { PlatformLogin, platformKey } from '../packages/accounts/deepseek.ts'
import { add, isolated, label, profiles, remove, rename } from '../packages/accounts/store.ts'

function memory() {
  const data = new Map<CredentialKey, CredentialRecord>()
  const store = {
    async listRecords() { return Array.from(data, ([key, record]) => ({ key, kind: record.kind })) },
    async readRecord(key) { return data.get(key) },
    async describeRecord(key) { return { configured: data.has(key), writable: true } },
    async deleteRecord(key) { data.delete(key) },
    async modifyRecord(key, update) {
      const next = await update(data.get(key))
      if (next) data.set(key, next)
      return data.get(key)
    },
  } satisfies Pick<CredentialProvider, 'listRecords' | 'readRecord' | 'describeRecord' | 'deleteRecord' | 'modifyRecord'>
  return { store, data }
}

test('rotating, renaming and removing one account never writes other grants or returns credentials in the directory', async () => {
  const { store, data } = memory()
  const original = credentialKey('openvulcan', 'chatgpt')
  const initial = { kind: 'grant', payload: { private: 'primary' } } as const
  data.set(original, initial)
  const a = await add(store, 'vendor', 'binding', 'Work', { type: 'api_key', key: 'first-key' })
  const b = await add(store, 'vendor', 'binding', 'Home', { type: 'api_key', key: 'second-key' })
  const first = isolated(store, a)
  const second = isolated(store, b)
  await assert.rejects(first.read(b.id))
  await assert.rejects(first.modify(b.id, async () => undefined))
  await assert.rejects(first.delete(b.id))
  const renamed = await rename(store, a, '  Main  ')
  assert.equal(renamed.label, 'Main')
  await first.modify(a.id, async () => ({ type: 'api_key', key: 'rotated' }))
  assert.deepEqual(await profiles(store), [renamed, b])
  assert.deepEqual(await first.read(a.id), { type: 'api_key', key: 'rotated' })
  await remove(store, a.id)
  await assert.rejects(first.modify(a.id, async () => ({ type: 'api_key', key: 'late' })))
  assert.deepEqual(await profiles(store), [b])
  assert.deepEqual(await second.read(b.id), { type: 'api_key', key: 'second-key' })
  assert.equal(data.get(original), initial)
  assert.equal(await localAuth.env(), undefined)
  for (const invalid of ['', ' ', 'a\nb', 'x'.repeat(49), 90]) assert.throws(() => label(invalid))
})

test('interactive OAuth prompts are account- and step-scoped and never publish the reply', async () => {
  const { store } = memory()
  const account = await add(store, 'test', 'binding', 'Work')
  const login = new ProviderLogin()
  const saved = isolated(store, account)
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  let started!: () => void
  const prompt = new Promise<void>(resolve => { started = resolve })
  const provider: Provider = {
    id: account.id, name: 'test', getModels: () => [],
    stream() { throw new Error() }, streamSimple() { throw new Error() },
    auth: { oauth: { name: 'test',
      async login(interaction) {
        started()
        const access = await interaction.prompt({ type: 'secret', message: 'code' })
        return { type: 'oauth', refresh: 'refresh', access, expires: Date.now() + 3600000 }
      },
      async refresh(auth) { return auth },
      async toAuth(auth) { return { apiKey: auth.access } },
    } },
  }
  login.start(account.id, provider, saved, 'oauth', finish)
  await prompt
  const step = login.challenge?.step
  assert(step)
  assert.throws(() => login.answer('wrong', step, 'other'))
  assert.throws(() => login.answer(account.id, step - 1, 'other'))
  login.answer(account.id, step, 'private')
  assert.throws(() => login.answer(account.id, step, 'other'))
  await done
  assert.equal(login.failed, undefined)
  assert.equal(login.challenge, undefined)
  const actual = await saved.read(account.id)
  assert(actual?.type === 'oauth' && actual.access === 'private')
})

test('DeepSeek platform logins release only their own grant to the official origin and revoke independently', async t => {
  const { store, data } = memory()
  const grant = (token: string): CredentialRecord => ({
    kind: 'grant', payload: { version: 1, token, issuer: 'https://platform.deepseek.com' },
  })
  const main = credentialKey('deepseek-account-platform', 'default')
  data.set(main, grant('main'))
  data.set(platformKey('one'), grant('first'))
  data.set(platformKey('two'), grant('second'))
  const disposed = new AbortController()
  t.after(() => disposed.abort())
  const one = new PlatformLogin(store, 'one', disposed.signal, () => {})
  const two = new PlatformLogin(store, 'two', disposed.signal, () => {})
  const url = 'https://api.deepseek.com/anthropic/v1/messages'
  const [first, second] = await Promise.all([one.credential(url), two.credential(url)])
  assert.equal(first?.headers['x-dsh-auth-token'], 'first')
  assert.equal(second?.headers['x-dsh-auth-token'], 'second')
  assert.equal(await one.credential('https://other.invalid/models'), undefined)
  await first?.reject?.()
  assert.equal(first?.revoked.aborted, true)
  assert.equal(await one.credential(url), undefined)
  assert.equal(second?.revoked.aborted, false)
  assert.deepEqual(data.get(main), grant('main'))
  assert.deepEqual(data.get(platformKey('two')), grant('second'))
})
