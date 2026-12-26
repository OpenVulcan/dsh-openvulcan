import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { imageUsage } from '../packages/media/cost.ts'
import type { ImagePrice } from '../packages/model-catalog/runtime.ts'

const rate: ImagePrice = { unit: 'usd-per-million-tokens', asOf: '2026-12-26',
  textInput: 5, imageInput: 8, imageOutput: 30 }
const actual = { input_tokens: 100, output_tokens: 1000, total_tokens: 1100,
  input_tokens_details: { text_tokens: 20, image_tokens: 80 },
  output_tokens_details: { text_tokens: 0, image_tokens: 1000 } }

test('the signed price applies to text, reference images and image output independently', () => {
  const result = imageUsage({ ...actual, private: 42, input_tokens_details: { ...actual.input_tokens_details, url: 'private' } }, rate)
  assert.deepEqual(result.usage, actual)
  assert.deepEqual(result.cost, { currency: 'USD', estimated: true, price_date: rate.asOf,
    total_usd: 0.03074, text_input_usd: 0.0001, image_input_usd: 0.00064, image_output_usd: 0.03 })
  const generation = { ...actual, input_tokens_details: { text_tokens: 100, image_tokens: 0 }, output_tokens_details: undefined }
  assert.equal(imageUsage(generation, { ...rate, textInput: 1.255 }).cost?.total_usd, 0.0301255)
  assert.equal(imageUsage(actual, { ...rate, textInput: 0, imageInput: 0, imageOutput: 0 }).cost?.total_usd, 0)
})

test('missing prices, incomplete counters, inconsistent output and overflow are never billed as zero', () => {
  const free = imageUsage(actual, undefined)
  assert.equal(free.cost, null)
  assert.deepEqual(free.usage, actual)
  for (const raw of [null, false, [], {}, { ...actual, total_tokens: 1101 },
    { ...actual, input_tokens_details: { text_tokens: 20 } },
    { ...actual, input_tokens_details: { text_tokens: 19, image_tokens: 80 } },
    { ...actual, output_tokens_details: { text_tokens: 2, image_tokens: 998 } },
    { ...actual, output_tokens_details: null }, { ...actual, output_tokens: '1000' },
    { ...actual, output_tokens: 0.1 }, { ...actual, input_tokens: -1 },
    { ...actual, output_tokens: 1e13, total_tokens: 1e13 + 100, output_tokens_details: undefined }]) {
    const result = imageUsage(raw, rate)
    assert.equal(result.cost, null)
    assert('cost_unavailable_reason' in result && result.cost_unavailable_reason)
  }
})
