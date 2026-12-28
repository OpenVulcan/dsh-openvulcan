import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'

const challenges = new Map()
let approved = 0
export function qwenFixture(url, init) {
  assert.equal(init.redirect, 'error')
  assert.equal(init.method, 'POST')
  const auth = new Headers(init.headers).get('Authorization')
  const params = url.searchParams
  if (url.host === 't.qianwenai.com') {
    assert.equal(auth, null)
    const id = params.get('client_id')
    if (url.pathname === '/cli/device/code') {
      assert.equal(params.get('code_challenge_method'), 'S256')
      challenges.set(id, params.get('code_challenge'))
      return Response.json({ Success: true, Data: { VerificationUrl: 'https://account.qianwenai.com/approve',
        Token: 'private-device', ExpiresIn: 90, Interval: 2 } })
    }
    assert.equal(url.pathname, '/cli/device/token')
    assert.equal(params.get('token'), 'private-device')
    assert.equal(createHash('sha256').update(params.get('code_verifier')).digest('base64url'), challenges.get(id))
    return Response.json({ Success: true, Data: { Status: 'complete', Credentials: { AccessToken: 'fixture-management-' + ++approved,
      ExpireTime: new Date(Date.now() + 3600000).toISOString() } } })
  }
  if (url.host === 'cli.qianwenai.com') {
    assert.equal(url.pathname, '/data/v2/api.json')
    assert.match(auth, /^Bearer fixture-management-[12]$/)
    assert.equal(JSON.parse(init.body).action, 'GenerateCLIAccessToken')
    return Response.json({ code: '200', successResponse: true, data: { cliAccessToken: 'fixture-exchange-' + auth.at(-1) } })
  }
  assert.equal(url.host, 'cs-data.qianwenai.com')
  assert.equal(url.pathname, '/cli/api.json')
  assert.match(auth, /^Bearer fixture-exchange-[12]$/)
  const { Api, Data } = JSON.parse(new URLSearchParams(init.body).get('params'))
  assert.equal(Api, params.get('api'))
  assert.equal(Data.cornerstoneParam.consoleSite, 'QIANWENAI')
  const now = Date.now()
  const data = {
    'quota-config': { lite: { monthly: 20000 } },
    subscription: { specCode: 'lite', status: 'VALID', startTime: now - 5000, endTime: now + 86400000 },
    usage: { per1MonthPercentage: auth.endsWith('-1') ? .135 : .75, per1MonthResetTime: now + 86400000 },
  }[Api.split('/').at(-1)]
  assert(data)
  return Response.json({ code: '200', successResponse: true, data: { success: true,
    DataV2: { ret: ['SUCCESS::ok'], data: { success: true, code: 'SUCCESS', data } } } })
}
