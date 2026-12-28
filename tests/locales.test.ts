import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { en, languages } from '../packages/model-manager/locales.ts'
import { skillLocales } from '../packages/skills/locales.ts'
import { respond } from '../packages/provider-chatgpt/callback.ts'

test('all UI dictionaries cover the same messages, placeholders and Cordis metadata', () => {
  assert.deepEqual(Object.keys(skillLocales).sort(), Object.keys(languages).sort())
  for (const dict of Object.values(skillLocales)) {
    assert.deepEqual(Object.keys(dict).sort(), Object.keys(skillLocales.en).sort())
    assert(Object.values(dict).every(text => text.trim()))
  }
  const variables = (text: string) => (text.match(/\{\w+\}/g) ?? []).sort()
  for (const [id, dict] of Object.entries(languages)) {
    assert.equal(dict.languageTag, id)
    assert.deepEqual(Object.keys(dict).sort(), Object.keys(en).sort())
    for (const key of Object.keys(en) as (keyof typeof en)[]) {
      assert(dict[key].trim(), id + '/' + key)
      assert.deepEqual(variables(dict[key]), variables(en[key]), id + '/' + key)
    }
    for (const prefix of ['', 'models/', 'theme/', 'environment/', 'skills/']) {
      const file = new URL('../packages/openvulcan/locale/' + prefix + id + '.json', import.meta.url)
      const { meta } = JSON.parse(readFileSync(file, 'utf8'))
      assert(meta.title.trim() && meta.description.trim())
    }
  }
})

test('loopback sign-in responses use fixed localized text without reflecting OAuth parameters', async t => {
  const server = createServer((req, res) => respond(res, req.url?.startsWith('/error') ? 400 : 200,
    req.headers['accept-language']))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const address = server.address()
  assert(address && typeof address !== 'string')
  const origin = 'http://127.0.0.1:' + address.port
  const policies = new Set<string>()
  for (const lang of [...Object.keys(languages), 'constructor']) {
    for (const path of ['/error', '/auth/callback']) {
      const res = await fetch(origin + path + '?code=test-no-reflection&state=secret-state',
        { headers: { 'Accept-Language': lang + '-XX,en;q=0.9' } })
      assert.equal(res.status, path === '/error' ? 400 : 200)
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
      assert.equal(res.headers.get('cache-control'), 'no-store')
      const policy = res.headers.get('content-security-policy')!
      assert.match(policy, /default-src 'none'/)
      assert(!policies.has(policy))
      policies.add(policy)
      const html = await res.text()
      assert(html.includes('lang="' + (lang === 'constructor' ? 'en' : lang) + '"'))
      assert(!/test-no-reflection|secret-state/.test(html))
      assert(!/<(?:script|link|img)[^>]*(?:href|src)="https?:/i.test(html))
    }
  }
})
