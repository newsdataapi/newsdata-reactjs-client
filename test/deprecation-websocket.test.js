// The deprecation warning of websocketRegister() is reported once per process,
// whichever class it is called on. This file (its own process under
// node --test) makes the first deprecated call on the WebSocket class.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NewsDataApiClient } from '../src/core/client.js';
import { NewsDataApiWebSocket } from '../src/core/websocket.js';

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

class NoWebSocket {}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('the WebSocket-class websocketRegister reports the deprecation, once for both classes', async () => {
  const fetchStub = stubFetch();
  const client = new NewsDataApiClient('key', { fetch: fetchStub });
  const ws = new NewsDataApiWebSocket(client, { WebSocket: NoWebSocket });
  const warnings = [];
  const onWarning = (warning) => {
    if (warning.code === 'NEWSDATA_WEBSOCKET_REGISTER') warnings.push(warning);
  };
  process.on('warning', onWarning);
  try {
    const res = await ws.websocketRegister({ q: 'x' });
    await flush();
    assert.equal(res.results.registration_id, 'reg-1');
    assert.equal(new URL(fetchStub.calls[0].url).pathname, '/api/2/websocket/register/news');
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].name, 'DeprecationWarning');
    assert.equal(warnings[0].message, MESSAGE);

    await ws.websocketRegister({ q: 'y' });
    await client.websocketRegister({ q: 'z' });
    await flush();
    assert.equal(warnings.length, 1, 'the warning is reported only once');
  } finally {
    process.off('warning', onWarning);
  }
});
