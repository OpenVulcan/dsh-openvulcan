import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import type { CredentialStore, OAuthCredential } from '@earendil-works/pi-ai'
import { miniMaxLogin, miniMaxToken } from '../packages/accounts/minimax.ts'

for (const [id, domain] of [['minimax', 'minimax.io'], ['minimax-cn', 'minimaxi.com']] as const) {
  test('device flow, PKCE, pending and refresh under account lock for ' + id, async t => {
    const auth = miniMaxLogin(id)
    const signal = new AbortController().signal
    let challenge = '', polls = 0, refreshes = 0
    const expires = Date.now() + 7200000
    const verificationUri = 'https://platform.' + domain + '/verify'
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const form = init.body as URLSearchParams
      assert.equal(init.redirect, 'error')
      assert.equal(init.method, 'POST')
      assert(form.get('client_id'))
      if (url === 'https://account.' + domain + '/oauth2/device/code') {
        challenge = form.get('code_challenge')!
        assert.equal(form.get('code_challenge_method'), 'S256')
        assert.equal(form.get('scope'), 'openid profile coding_plan')
        return Response.json({ state: form.get('state'), user_code: 'USER-1', verification_uri: verificationUri,
          interval: 2, expired_in: Date.now() + 10000 })
      }
      assert.equal(url, 'https://account.' + domain + '/oauth2/token')
      if (form.get('grant_type') === 'refresh_token') {
        refreshes++
        assert.equal(form.get('refresh_token'), 'rotating')
        return Response.json({ status: 'success', access_token: 'renewed', expired_in: expires })
      }
      assert.equal(form.get('user_code'), 'USER-1')
      assert.equal(createHash('sha256').update(form.get('code_verifier')!).digest('base64url'), challenge)
      return Response.json(++polls === 1 ? { status: 'pending' } : {
        status: 'success', resource_url: 'https://api.' + domain, access_token: 'granted',
        refresh_token: 'rotating', expired_in: expires,
      })
    })
    let displayed = false
    const initial = await auth.login({ signal, prompt: async () => { throw new Error() }, notify: event => {
      assert(event.type === 'device_code')
      assert.equal(event.verificationUri, verificationUri)
      assert.equal(event.userCode, 'USER-1')
      displayed = true
    } })
    assert(displayed)
    assert.equal(initial.expires, expires)
    assert.deepEqual(await auth.toAuth(initial), { headers: { Authorization: 'Bearer granted' } })
    let grant: OAuthCredential = { ...initial, expires: 1 }
    let tail = Promise.resolve()
    const store: CredentialStore = { read: async () => grant, delete: async () => {}, list: async () => [],
      async modify(_, mutate) {
        tail = tail.then(async () => {
          const next = await mutate(grant)
          if (next?.type === 'oauth') grant = next
        })
        await tail
        return grant
      } }
    const read = () => miniMaxToken(store, 'account', id, signal)
    assert.deepEqual(await Promise.all([read(), read()]), ['renewed', 'renewed'])
    assert.equal(refreshes, 1)
    assert.equal(grant.refresh, 'rotating')
    await assert.rejects(miniMaxLogin(id === 'minimax' ? 'minimax-cn' : 'minimax').toAuth(grant))
  })
}

test('device login never follows a wrong state, foreign platform, expired challenge or rejected business status', async t => {
  let invalid: object = {}
  const controller = new AbortController()
  let polls = 0, prompts = 0
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (url.endsWith('/token')) { polls++; throw new Error() }
    return Response.json({ state: (init.body as URLSearchParams).get('state'), expired_in: Date.now() + 5000,
      verification_uri: 'https://platform.minimax.io/verify', user_code: 'HELPER', interval: 1, ...invalid })
  })
  const call = () => miniMaxLogin('minimax').login({ signal: controller.signal, prompt: async () => '',
    notify: () => { prompts++; controller.abort() } })
  for (invalid of [{ state: 'mismatch' }, { verification_uri: 'https://platform.minimaxi.com' },
    { expired_in: 300 }, { interval: -1 }, { base_resp: { status_code: 5 } }]) await assert.rejects(call())
  assert.equal(prompts, 0)
  invalid = {}
  await assert.rejects(call())
  assert.equal(prompts, 1)
  assert.equal(polls, 0)
})

test('refresh rejects cross-region resource URLs', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({ status: 'success', expired_in: Date.now() + 7200000,
    access_token: 'other', resource_url: 'https://api.minimaxi.com' }))
  await assert.rejects(miniMaxLogin('minimax').refresh({ type: 'oauth', region: 'minimax', refresh: 'test',
    access: 'prior', expires: 1 }, new AbortController().signal))
})
