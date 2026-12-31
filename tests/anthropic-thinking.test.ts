import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { normalizeContext, type Provider } from '@earendil-works/pi-ai'
import { resolveProfiles } from '../packages/accounts/resolver.mjs'
import { compileGateway, withLimits, type Gateway } from '../packages/accounts/services.ts'

const api = 'anthropic-messages'
const baseURL = 'https://test.invalid/gateway'
const id = 'claude-opus-5-6'

async function capture(provider: Provider, modelId: string) {
  const model = provider.getModels().find(m => m.id === modelId)!
  assert(model)
  const bodies: { thinking?: { type: string; budget_tokens?: number }; output_config?: { effort: string } }[] = []
  const context = normalizeContext({ messages: [{ role: 'user', content: 'test', timestamp: Date.now() }] })
  await provider.streamSimple(model, context, {
    apiKey: 'test-fixture', reasoning: 'high', maxTokens: 32768,
    fetch: async (input, init) => {
      const request = new Request(input, init)
      bodies.push(await request.json())
      return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'test' } }, { status: 400 })
    },
  }).result()
  assert.equal(bodies.length, 1)
  return bodies[0]!
}

test('custom profiles omit the thinking budget only on the adaptive model', async () => {
  const common = { contextWindow: 375000, maxTokens: 128000, reasoningEfforts: { high: 'high' } }
  const profile = resolveProfiles({ custom: { api, baseURL, models: [
    { ...common, id, compat: { forceAdaptiveThinking: true } },
    { ...common, id: 'budget', compat: { forceAdaptiveThinking: false } },
  ] } }).get('custom')!
  const adaptive = await capture(profile.piProvider!, id)
  assert.equal(adaptive.thinking?.type, 'adaptive')
  assert(!Object.hasOwn(adaptive.thinking!, 'budget_tokens'))
  assert.equal(adaptive.output_config?.effort, 'high')
  const budget = await capture(profile.piProvider!, 'budget')
  assert.equal(budget.thinking?.type, 'enabled')
  assert(budget.thinking!.budget_tokens! > 0)
})

test('a gateway retains its own thinking default unless the model overrides it', async () => {
  const gateway: Gateway = { name: 'Test', id: 'test', owner: 'test', baseURL, apis: [api], models: [
    { id, name: 'Demo', api, contextWindow: 375000, maxContextWindow: 375000, input: ['text'], reasoningEfforts: ['high'] },
  ] }
  const adaptive = withLimits(gateway, { ['test/' + id]: { forceAdaptiveThinking: true } })
  const body = await capture(compileGateway(adaptive).piProvider!, id)
  assert.equal(body.thinking?.type, 'adaptive')
  assert(!Object.hasOwn(body.thinking!, 'budget_tokens'))
  const original = await capture(compileGateway(gateway).piProvider!, id)
  assert.equal(original.thinking?.type, 'enabled')
  const declared: Gateway = { ...gateway, models: gateway.models.map(m => ({ ...m, capabilities: { thinking: 'adaptive' } })) }
  const mode = (service: Gateway) => compileGateway(service).piProvider!.getModels()
    .find(model => model.id === id && model.api === api)?.compat
  assert.deepEqual(mode(declared), { forceAdaptiveThinking: true })
  assert.deepEqual(mode(withLimits(declared, { ['test/' + id]: { forceAdaptiveThinking: false } })), { forceAdaptiveThinking: false })
})
