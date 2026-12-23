// websocketRegister() is deprecated. Its warning is reported once per process,
// so these tests live in their own file (node --test runs each file in a
// fresh process) and the first test is the first deprecated call made here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NewsDataApiClient } from '../src/core/client.js';
import { NewsDataApiWebSocket } from '../src/core/websocket.js';
import { NewsdataValidationError } from '../src/core/errors.js';
import { WS_NEWS_TYPE } from '../src/core/constants.js';

const MESSAGE = 'websocketRegister() is deprecated and will be removed in a future release; '
  + 'use websocketRegisterNews() instead, or websocketRegisterMarket() for market news';

function mockResponse(status, body) {
  return {
    status,
    headers: new Headers(),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

const registered = () => mockResponse(200, { status: 'success', results: { registration_id: 'reg-1' } });

function stubFetch() {
  const calls = [];
  const fn = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET' });
    return registered();
  };
  fn.calls = calls;
  return fn;
}

class NoWebSocket {}

function setup() {
  const fetchStub = stubFetch();
  const client = new NewsDataApiClient('key', { fetch: fetchStub });
  const ws = new NewsDataApiWebSocket(client, { WebSocket: NoWebSocket });
  return { fetchStub, client, ws };
}

/** Record this SDK's deprecation warnings until `stop()`. */
function captureWarnings() {
  const warnings = [];
  const onWarning = (warning) => {
    if (warning.code === 'NEWSDATA_WEBSOCKET_REGISTER') warnings.push(warning);
  };
  process.on('warning', onWarning);
  return {
    warnings,
    // warnings are delivered asynchronously: let them arrive first
    stop: async () => {
      await new Promise((resolve) => setImmediate(resolve));
      process.off('warning', onWarning);
    },
  };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('websocketRegister reports its deprecation once per process; the new methods never do', async () => {
  const { client, ws } = setup();
  const capture = captureWarnings();
  try {
    await client.websocketRegisterNews({ q: 'x' });
    await client.websocketRegisterMarket({ market_id: 'aapl-us-vy' });
    await ws.websocketRegisterNews({ q: 'x' });
    await ws.websocketRegisterMarket({ market_id: 'aapl-us-vy' });
    await flush();
    assert.equal(capture.warnings.length, 0, 'the new methods must not warn');

    await client.websocketRegister({ q: 'x' });
    await flush();
    assert.equal(capture.warnings.length, 1);
    const [warning] = capture.warnings;
    assert.equal(warning.name, 'DeprecationWarning');
    assert.equal(warning.code, 'NEWSDATA_WEBSOCKET_REGISTER');
    assert.equal(warning.message, MESSAGE);

    // once per process, shared by both classes
    await client.websocketRegister({ q: 'y' });
    await ws.websocketRegister({ q: 'z' });
    await flush();
    assert.equal(capture.warnings.length, 1, 'the warning is reported only once');
  } finally {
    await capture.stop();
  }
});

test('websocketRegister still registers a news query', async () => {
  const { fetchStub, client } = setup();
  const res = await client.websocketRegister({ q: 'x' });
  assert.equal(res.results.registration_id, 'reg-1');
  const { url, method } = fetchStub.calls[0];
  assert.equal(method, 'POST');
  assert.equal(new URL(url).pathname, '/api/2/websocket/register/news');
  const query = new URL(url).searchParams;
  assert.ok(!query.has('news_type'), 'news_type must not be sent');
  assert.equal(query.get('q'), 'x');
});

test('websocketRegister takes exactly the parameters of websocketRegisterNews', async () => {
  const { fetchStub, client } = setup();
  const cases = [
    { q: 'x', category: 'business', region: 'new-york-us', content: true },
    { q: 'x', exclude_category: 'sports' },
    { rawQuery: 'q=x&category=business' },
  ];
  for (const params of cases) {
    await client.websocketRegister(params);
    await client.websocketRegisterNews(params);
    const [deprecated, news] = fetchStub.calls.splice(0).map((call) => call.url);
    assert.equal(deprecated, news, JSON.stringify(params));
  }

  const rejected = [
    { market_id: 'aapl-us-vy' },
    { rawQuery: 'market_id=aapl-us-vy' },
    { q: 'x', news_type: 'news' },
    { q: 'x', news_type: 'market' },
    { rawQuery: 'q=x&news_type=market' },
    { from_date: '2026-01-01' },
  ];
  for (const params of rejected) {
    let promise;
    assert.doesNotThrow(() => { promise = client.websocketRegister(params); }, JSON.stringify(params));
    await assert.rejects(promise, NewsdataValidationError, JSON.stringify(params));
  }
  assert.equal(fetchStub.calls.length, 0, 'nothing may be sent');
});

test('the deprecated WebSocket-class websocketRegister calls the client news method', async () => {
  const calls = [];
  const client = {
    websocketRegisterNews: async (params) => { calls.push(['websocketRegisterNews', params]); return 'news'; },
    websocketRegister: async (params) => { calls.push(['websocketRegister', params]); return 'deprecated'; },
  };
  const ws = new NewsDataApiWebSocket(client, { WebSocket: NoWebSocket });
  assert.equal(await ws.websocketRegister({ q: 'x' }), 'news');
  assert.deepEqual(calls, [['websocketRegisterNews', { q: 'x' }]]);
});

test('the deprecated WebSocket-class websocketRegister registers a news query', async () => {
  const { fetchStub, ws } = setup();
  const res = await ws.websocketRegister({ q: 'x', category: 'business' });
  assert.equal(res.results.registration_id, 'reg-1');
  const { url, method } = fetchStub.calls[0];
  assert.equal(method, 'POST');
  assert.equal(new URL(url).pathname, '/api/2/websocket/register/news');
  assert.equal(new URL(url).searchParams.get('category'), 'business');
  await assert.rejects(ws.websocketRegister({ market_id: 'aapl-us-vy' }), NewsdataValidationError);
  assert.equal(fetchStub.calls.length, 1, 'the rejected call sends nothing');
});

test('WS_NEWS_TYPE stays as a deprecated constant with the value news', () => {
  assert.equal(WS_NEWS_TYPE, 'news');
});
