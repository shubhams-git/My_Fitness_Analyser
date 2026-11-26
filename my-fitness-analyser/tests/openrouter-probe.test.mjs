import assert from 'node:assert/strict';
import test from 'node:test';
import { isFreeRoute, pinnedProvider } from '../scripts/probe-openrouter.mjs';

const free = {
  id: 'vendor/model:free',
  pricing: { prompt: '0', completion: '0.00', discount: 0.2 },
  supported_parameters: ['response_format', 'structured_outputs']
};

test('OpenRouter probe requires an explicit free variant, zero prices and structured output', () => {
  assert.equal(isFreeRoute(free), true);
  assert.equal(isFreeRoute({ ...free, id: 'vendor/model' }), false);
  assert.equal(isFreeRoute({ ...free, id: 'openrouter/free' }), false);
  assert.equal(isFreeRoute({ ...free, pricing: { prompt: '0' } }), false);
  assert.equal(isFreeRoute({ ...free, pricing: { ...free.pricing, request: '0.00001' } }), false);
  assert.equal(isFreeRoute({ ...free, pricing: { ...free.pricing, completion: '' } }), false);
  assert.equal(isFreeRoute({ ...free, supported_parameters: ['response_format'] }), false);
  assert.equal(isFreeRoute({ ...free, native_tools: ['web_search'] }), false);
});

test('OpenRouter probe pins the reviewed endpoint and disallows paid or fallback routes', () => {
  assert.deepEqual(pinnedProvider('example/region', true), {
    only: ['example/region'], allow_fallbacks: false, require_parameters: true,
    max_price: { prompt: 0, completion: 0, request: 0 }, zdr: true, data_collection: 'deny'
  });
});
