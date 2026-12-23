// Where process.emitWarning does not exist, the once-per-process deprecation
// of websocketRegister() goes to console.warn. The flag is per process, so this
// lives in its own file (node --test runs each file in a fresh process) and the
// first test is the first deprecated call made here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NewsDataApiClient } from '../src/core/client.js';

const MESSAGE = 'websocketRegister() is deprecated and will be removed in a future release; '
  + 'use websocketRegisterNews() instead, or websocketRegisterMarket() for market news';

function stubFetch() {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET' });
    return {
      status: 200,
      headers: new Headers(),
      text: async () => JSON.stringify({ status: 'success', results: { registration_id: 'reg-1' } }),
    };
  };
  fn.calls = calls;
  return fn;
}

test('without process.emitWarning the deprecation goes to console.warn, once', async () => {
  const fetchStub = stubFetch();
  const client = new NewsDataApiClient('key', { fetch: fetchStub });
  const logged = [];
  const originalEmitWarning = process.emitWarning;
  const originalWarn = console.warn;
  let first;
  let second;
  // The warning is reported synchronously when the call starts, so the stubs
  // are only in place while the two calls are made.
  process.emitWarning = undefined;
  console.warn = (...args) => { logged.push(args); };
  try {
    first = client.websocketRegister({ q: 'x' });
    second = client.websocketRegister({ q: 'y' });
  } finally {
    process.emitWarning = originalEmitWarning;
    console.warn = originalWarn;
  }
  const res = await first;
  await second;
  assert.equal(res.results.registration_id, 'reg-1');
  assert.equal(new URL(fetchStub.calls[0].url).pathname, '/api/2/websocket/register/news');
  assert.deepEqual(logged, [[MESSAGE]]);
});
