import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NewsDataApiClient } from '../src/core/client.js';
import { NewsDataApiWebSocket } from '../src/core/websocket.js';
import {
  NewsdataValidationError,
  NewsdataWebSocketAuthError,
  NewsdataWebSocketError,
} from '../src/core/errors.js';

function mockResponse(status, body) {
  return {
    status,
    headers: new Headers(),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

function stubFetch(responses) {
  const calls = [];
  const queue = [...responses];
  const fn = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? 'GET' });
    const next = queue.shift();
    if (typeof next === 'function') return next();
    return next ?? mockResponse(200, { status: 'success', results: {} });
  };
  fn.calls = calls;
  return fn;
}

/**
 * A scriptable stand-in for the global WebSocket. `script` runs with the
 * socket instance once listeners are attached, and drives the events.
 */
function fakeWebSocketFactory(script) {
  const instances = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.closed = false;
      instances.push(this);
      // Let the caller attach listeners before anything fires.
      queueMicrotask(() => script(this, instances.length));
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    emit(type, event) {
      for (const fn of this.listeners.get(type) ?? []) fn(event);
    }

    open() { this.emit('open', {}); }

    message(data) {
      this.emit('message', { data: typeof data === 'string' ? data : JSON.stringify(data) });
    }

    drop(code = 1006, reason = '') { this.emit('close', { code, reason }); }

    close() {
      if (this.closed) return;
      this.closed = true;
      this.emit('close', { code: 1000, reason: '' });
    }
  }
  FakeWebSocket.instances = instances;
  return FakeWebSocket;
}

const article = (id, title) => JSON.stringify({
  status: 'success', total_results: 1, results: [{ id, title }],
});

function wsClient(fetchStub = stubFetch([])) {
  return new NewsDataApiClient('key', { fetch: fetchStub });
}

test('stream yields each response as it arrives', async () => {
  const FakeWebSocket = fakeWebSocketFactory((socket) => {
    socket.open();
    socket.message(article('a1', 'one'));
    socket.message(article('a2', 'two'));
  });
  const ws = new NewsDataApiWebSocket(wsClient(), { WebSocket: FakeWebSocket });

  const titles = [];
  for await (const response of ws.stream('reg-1')) {
    titles.push(response.results[0].title);
    if (titles.length === 2) break;
  }
  assert.deepEqual(titles, ['one', 'two']);
});

test('stream sends apikey and registration_id in the query', async () => {
  const FakeWebSocket = fakeWebSocketFactory((socket) => {
    socket.open();
    socket.message(article('a1', 'one'));
  });
  const ws = new NewsDataApiWebSocket(wsClient(), { WebSocket: FakeWebSocket });

  // eslint-disable-next-line no-unused-vars
  for await (const _ of ws.stream('reg-42')) break;

  const { url } = FakeWebSocket.instances[0];
  assert.match(url, /apikey=key/);
  assert.match(url, /registration_id=reg-42/);
});

test('stream skips malformed frames', async () => {
  const FakeWebSocket = fakeWebSocketFactory((socket) => {
    socket.open();
    socket.message('not json at all');
    socket.message(article('a1', 'one'));
  });
  const ws = new NewsDataApiWebSocket(wsClient(), { WebSocket: FakeWebSocket });

  const seen = [];
  for await (const response of ws.stream('reg-1')) {
    seen.push(response.results[0].title);
    break;
  }
  assert.deepEqual(seen, ['one'], 'the malformed frame should be skipped, not yielded');
});

test('close code 1008 raises a permanent auth error and does not reconnect', async () => {
  let connections = 0;
  const FakeWebSocket = fakeWebSocketFactory((socket, n) => {
    connections = n;
    socket.drop(1008, 'quota exhausted');
  });
  // reconnect stays ON to prove a permanent rejection is not retried.
  const ws = new NewsDataApiWebSocket(wsClient(), { WebSocket: FakeWebSocket });

  await assert.rejects(
    async () => {
      // eslint-disable-next-line no-unused-vars
      for await (const _ of ws.stream('reg-1')) { /* unreachable */ }
    },
    (err) => {
      assert.ok(err instanceof NewsdataWebSocketAuthError, `got ${err.name}`);
      assert.match(err.message, /quota exhausted/);
      return true;
    },
  );
  assert.equal(connections, 1, 'a permanent rejection must not retry');
});

// The server always accepts the handshake, then closes with 1008 on a
// permanent rejection; the close reason is the bare error code.
for (const reason of ['Unauthorized', 'ApiLimitExceeded', 'DeviceLimitExceeded']) {
  test(`close 1008 "${reason}" is permanent`, async () => {
    const FakeWebSocket = fakeWebSocketFactory((socket) => {
      socket.open();
      socket.drop(1008, reason);
    });
    const ws = new NewsDataApiWebSocket(wsClient(), { WebSocket: FakeWebSocket });

    await assert.rejects(
      async () => {
        // eslint-disable-next-line no-unused-vars
        for await (const _ of ws.stream('reg-1')) { /* unreachable */ }
      },
      (err) => {
        assert.ok(err instanceof NewsdataWebSocketAuthError, `got ${err.name}`);
        assert.match(err.message, new RegExp(reason));
        assert.equal(err.code, reason, 'without an error frame the code is the close reason');
        return true;
      },
    );
  });
}

// ---- refusals: the server's error frame ------------------------------------
// On a refusal the server accepts the handshake, sends ONE error frame and
// closes. The frame is never yielded; it is raised with the close.

const refusal = (code, message) => ({ status: 'error', results: { message, code } });

test('a refused stream yields nothing and raises the server message on close 1008', async () => {
  const frame = refusal('Unauthorized', 'Your API key is invalid or the registration was not found.');
  let connections = 0;
  const FakeWebSocket = fakeWebSocketFactory((socket, n) => {
    connections = n;
    socket.open();
    socket.message(frame);
    socket.drop(1008, 'Unauthorized');
  });
  const ws = new NewsDataApiWebSocket(wsClient(), { WebSocket: FakeWebSocket });

  const yielded = [];
  await assert.rejects(
    async () => {
      for await (const response of ws.stream('reg-1')) yielded.push(response);
    },
    (err) => {
      assert.ok(err instanceof NewsdataWebSocketAuthError, `got ${err.name}`);
      assert.equal(err.message, frame.results.message);
      assert.equal(err.code, 'Unauthorized');
      assert.deepEqual(err.responseBody, frame);
      return true;
    },
  );
  assert.deepEqual(yielded, [], 'the error frame must not be handed over as news');
  assert.equal(connections, 1, 'a permanent rejection must not retry');
});

test('an error frame then close 1011 with reconnect off raises a stream error carrying the frame', async () => {
  const frame = refusal('ServerError', 'Something went wrong on our side.');
  const FakeWebSocket = fakeWebSocketFactory((socket) => {
    socket.open();
    socket.message(frame);
    socket.drop(1011, 'ServerError');
  });
  const ws = new NewsDataApiWebSocket(wsClient(), { WebSocket: FakeWebSocket, reconnect: false });

  const yielded = [];
  await assert.rejects(
    async () => {
      for await (const response of ws.stream('reg-1')) yielded.push(response);
    },
    (err) => {
      assert.ok(err instanceof NewsdataWebSocketError, `got ${err.name}`);
      assert.ok(!(err instanceof NewsdataWebSocketAuthError), '1011 is transient, not an auth error');
      assert.equal(err.message, frame.results.message);
      assert.equal(err.code, 'ServerError');
      assert.deepEqual(err.responseBody, frame);
      return true;
    },
  );
  assert.deepEqual(yielded, []);
});

test('an error frame then a normal close ends the stream quietly when reconnect is off', async () => {
  // A clean close is not an error, even after an error frame.
  const FakeWebSocket = fakeWebSocketFactory((socket) => {
    socket.open();
    socket.message(refusal('ServerError', 'closing'));
    socket.close();
  });
  const ws = new NewsDataApiWebSocket(wsClient(), { WebSocket: FakeWebSocket, reconnect: false });

  const yielded = [];
  for await (const response of ws.stream('reg-1')) yielded.push(response);
  assert.deepEqual(yielded, []);
});

test('the reconnect delay resets on connect but keeps growing while the server refuses', async () => {
  const delays = [];
  const client = new NewsDataApiClient('key', {
    fetch: stubFetch([]),
    logger: {
      warn: (message) => {
        const match = /reconnecting in (\d+)ms/.exec(message);
        if (match) delays.push(Number(match[1]));
      },
    },
  });
  const serverError = refusal('ServerError', 'temporarily unavailable');
  const FakeWebSocket = fakeWebSocketFactory((socket, n) => {
    if (n <= 2) { // the handshake fails: never opens
      socket.drop(1006);
      return;
    }
    if (n === 3) { // a healthy connection that later drops
      socket.open();
      socket.drop(1006);
      return;
    }
    if (n <= 6) { // accept, refuse, close 1011
      socket.open();
      socket.message(serverError);
      socket.drop(1011, 'ServerError');
      return;
    }
    socket.open();
    socket.message(article('a1', 'finally'));
  });
  const ws = new NewsDataApiWebSocket(client, {
    WebSocket: FakeWebSocket,
    reconnectDelay: 10,
    reconnectDelayMax: 1_000,
  });

  for await (const response of ws.stream('reg-1')) {
    if (response.status === 'success') break;
  }
  // 10, 20: handshake failures double. 10: a connect resets it. 20, 40, 80:
  // connections the server refuses restore the pre-connect delay and double.
  assert.deepEqual(delays, [10, 20, 10, 20, 40, 80]);
});

const activeTimers = () => process.getActiveResourcesInfo().filter((t) => t === 'Timeout').length;

/** Settle `promise`, or reject after `ms` so a hang fails the test instead of stalling it. */
function within(ms, promise) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`still pending after ${ms}ms`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

test('close() ends a stream that is waiting to reconnect, and clears its timer', async () => {
  const FakeWebSocket = fakeWebSocketFactory((socket) => {
    socket.open();
    socket.drop(1011, 'ServerError');
  });
  const ws = new NewsDataApiWebSocket(wsClient(), {
    WebSocket: FakeWebSocket,
    reconnectDelay: 5_000,
  });
  const timersBefore = activeTimers();

  const stream = ws.stream('reg-1');
  const pending = stream.next();
  await new Promise((resolve) => { setTimeout(resolve, 20); }); // dropped; now waiting 5 s

  const started = Date.now();
  ws.close();
  const result = await within(1_000, pending);
  assert.equal(result.done, true);
  assert.ok(Date.now() - started < 200, `took ${Date.now() - started}ms to stop`);
  assert.ok(activeTimers() <= timersBefore, 'the reconnect timer must not be left running');
});

// 1013 ("send timeout" — the client read too slowly) is transient.
test('close 1013 is transient and reconnects', async () => {
  const FakeWebSocket = fakeWebSocketFactory((socket, n) => {
    if (n === 1) {
      socket.open();
      socket.drop(1013, 'send timeout');
      return;
    }
    socket.open();
    socket.message(article('a1', 'after-reconnect'));
  });
  const ws = new NewsDataApiWebSocket(wsClient(), {
    WebSocket: FakeWebSocket,
    reconnectDelay: 1,
    reconnectDelayMax: 2,
  });

  const titles = [];
  for await (const response of ws.stream('reg-1')) {
    titles.push(response.results[0].title);
    break;
  }
  assert.deepEqual(titles, ['after-reconnect']);
});

test('a transient drop stops with a websocket error when reconnect is disabled', async () => {
  const FakeWebSocket = fakeWebSocketFactory((socket) => {
    socket.open();
    socket.drop(1006);
  });
  const ws = new NewsDataApiWebSocket(wsClient(), {
    WebSocket: FakeWebSocket,
    reconnect: false,
  });

  await assert.rejects(
    async () => {
      // eslint-disable-next-line no-unused-vars
      for await (const _ of ws.stream('reg-1')) { /* unreachable */ }
    },
    (err) => {
      assert.ok(err instanceof NewsdataWebSocketError, `got ${err.name}`);
      assert.ok(!(err instanceof NewsdataWebSocketAuthError), 'should not be an auth error');
      return true;
    },
  );
});

test('a transient drop reconnects when reconnect is enabled', async () => {
  const FakeWebSocket = fakeWebSocketFactory((socket, n) => {
    if (n === 1) {
      socket.open();
      socket.drop(1006); // transient
      return;
    }
    socket.open();
    socket.message(article('a1', 'after-reconnect'));
  });
  const ws = new NewsDataApiWebSocket(wsClient(), {
    WebSocket: FakeWebSocket,
    reconnectDelay: 1,
    reconnectDelayMax: 2,
  });

  const titles = [];
  for await (const response of ws.stream('reg-1')) {
    titles.push(response.results[0].title);
    break;
  }
  assert.deepEqual(titles, ['after-reconnect']);
  assert.ok(FakeWebSocket.instances.length >= 2, 'should have reconnected');
});

test('breaking out of the loop closes the socket', async () => {
  const FakeWebSocket = fakeWebSocketFactory((socket) => {
    socket.open();
    socket.message(article('a1', 'one'));
  });
  const ws = new NewsDataApiWebSocket(wsClient(), { WebSocket: FakeWebSocket });

  // eslint-disable-next-line no-unused-vars
  for await (const _ of ws.stream('reg-1')) break;

  assert.equal(FakeWebSocket.instances[0].closed, true);
});

test('stream rejects an empty registration id', async () => {
  const FakeWebSocket = fakeWebSocketFactory(() => {});
  const ws = new NewsDataApiWebSocket(wsClient(), { WebSocket: FakeWebSocket });
  await assert.rejects(
    async () => {
      // eslint-disable-next-line no-unused-vars
      for await (const _ of ws.stream('')) { /* unreachable */ }
    },
    NewsdataValidationError,
  );
});

// ---- query management ---------------------------------------------------

test('websocketRegister POSTs and injects news_type=news', async () => {
  const fetchStub = stubFetch([
    mockResponse(200, { status: 'success', results: { registration_id: 'reg-9' } }),
  ]);
  const client = wsClient(fetchStub);
  const res = await client.websocketRegister({ q: 'bitcoin' });

  assert.equal(res.results.registration_id, 'reg-9');
  assert.equal(fetchStub.calls[0].method, 'POST');
  assert.match(fetchStub.calls[0].url, /news_type=news/);
  assert.match(fetchStub.calls[0].url, /q=bitcoin/);
  assert.match(fetchStub.calls[0].url, /websocket\/register/);
});

test('websocketFetch GETs the fetch endpoint', async () => {
  const fetchStub = stubFetch([
    mockResponse(200, { status: 'success', total_results: 0, results: [] }),
  ]);
  await wsClient(fetchStub).websocketFetch();
  assert.equal(fetchStub.calls[0].method, 'GET');
  assert.match(fetchStub.calls[0].url, /websocket\/fetch/);
});

test('websocketFetch returns one flat entry per registered query', async () => {
  const entry = {
    registration_id: 'reg-9',
    active_clients: 2,
    last_used: '2026-11-20T10:15:00Z',
    news_type: 'news',
    query: { q: 'pizza' },
  };
  const fetchStub = stubFetch([
    mockResponse(200, { status: 'success', total_results: 1, results: [entry] }),
  ]);
  const res = await wsClient(fetchStub).websocketFetch();
  assert.equal(res.total_results, 1);
  assert.deepEqual(res.results, [entry]);
});

test('websocketDelete uses DELETE and carries registration_id', async () => {
  const fetchStub = stubFetch([
    mockResponse(200, { status: 'success', results: { deleted: true } }),
  ]);
  await wsClient(fetchStub).websocketDelete('reg-9');
  assert.equal(fetchStub.calls[0].method, 'DELETE');
  assert.match(fetchStub.calls[0].url, /registration_id=reg-9/);
});

test('websocketDelete rejects an empty id', async () => {
  await assert.rejects(wsClient().websocketDelete(''), NewsdataValidationError);
});

test('a resultless success envelope still succeeds on the websocket endpoints', async () => {
  const fetchStub = stubFetch([mockResponse(200, { status: 'success' })]);
  const res = await wsClient(fetchStub).websocketDelete('reg-9');
  assert.equal(res.status, 'success');
});

test('the WebSocket class delegates management calls to the client', async () => {
  const fetchStub = stubFetch([
    mockResponse(200, { status: 'success', results: { registration_id: 'reg-7' } }),
  ]);
  const FakeWebSocket = fakeWebSocketFactory(() => {});
  const ws = new NewsDataApiWebSocket(wsClient(fetchStub), { WebSocket: FakeWebSocket });
  const res = await ws.websocketRegister({ q: 'x' });
  assert.equal(res.results.registration_id, 'reg-7');
});

// ---- API version 2 ------------------------------------------------------
// The real-time service moved to API version 2: the management endpoints sit
// under /2/, `news_type` names the v2 news feed, and a registration takes the
// v2 filter vocabulary only.

test('the management endpoints are under API version 2', async () => {
  const cases = [
    [(c) => c.websocketRegister({ q: 'x' }), '2/websocket/register'],
    [(c) => c.websocketFetch(), '2/websocket/fetch'],
    [(c) => c.websocketDelete('reg-1'), '2/websocket/delete'],
  ];
  for (const [call, path] of cases) {
    const fetchStub = stubFetch([mockResponse(200, { status: 'success' })]);
    await call(wsClient(fetchStub));
    assert.ok(fetchStub.calls[0].url.includes(path), `${path}: ${fetchStub.calls[0].url}`);
  }
});

test('websocketRegister accepts the v2 filter names', async () => {
  const fetchStub = stubFetch([
    mockResponse(200, { status: 'success', results: { registration_id: 'reg-1' } }),
  ]);
  await wsClient(fetchStub).websocketRegister({
    q_in_meta: 'crypto',
    exclude_country: 'us',
    source_url: 'bbc.com',
    source_priority: 'top',
    content: true,
    remove_duplicate: true,
    exclude_field: 'description',
  });
  const { url } = fetchStub.calls[0];
  assert.match(url, /q_in_meta=crypto/);
  assert.match(url, /exclude_country=us/);
  assert.match(url, /source_url=bbc.com/);
  assert.match(url, /source_priority=top/);
  assert.match(url, /content=1/);
  assert.match(url, /remove_duplicate=1/);
  assert.match(url, /exclude_field=description/);
});

test('websocketRegister rejects the v1 filter names', async () => {
  const retired = [
    { qInTitle: 'x' }, { qInMeta: 'x' }, { excludecountry: 'us' },
    { excludecategory: 'tech' }, { excludelanguage: 'en' }, { domain: 'bbc' },
    { domainurl: 'bbc.com' }, { excludedomain: 'bbc' },
    { excludedomainurl: 'bbc.com' }, { prioritydomain: 'top' },
    { full_content: true }, { removeduplicate: true },
    { excludefield: 'description' },
  ];
  for (const params of retired) {
    const name = Object.keys(params)[0];
    await assert.rejects(
      wsClient().websocketRegister(params),
      NewsdataValidationError,
      `${name} is no longer a register filter`,
    );
  }
});

test('websocketRegister rejects a v1 name passed through rawQuery', async () => {
  await assert.rejects(
    wsClient().websocketRegister({ rawQuery: 'qInTitle=pizza' }),
    NewsdataValidationError,
  );
});

test('websocketRegister keeps the v2 source_url mutex group', async () => {
  await assert.rejects(
    wsClient().websocketRegister({
      source_url: 'a.com', exclude_source_url: 'b.com',
    }),
    NewsdataValidationError,
  );
});

test('websocketRegister rejects the date and paging filters', async () => {
  for (const params of [{ from_date: '2026-01-01' }, { page: 'p2' }, { sort: 'relevance' }]) {
    await assert.rejects(
      wsClient().websocketRegister(params),
      NewsdataValidationError,
      `${Object.keys(params)[0]} does not apply to a standing query`,
    );
  }
});

test('websocketRegister rejects news_type: the client sets it', async () => {
  const fetchStub = stubFetch([]);
  await assert.rejects(
    wsClient(fetchStub).websocketRegister({ q: 'x', news_type: 'market' }),
    NewsdataValidationError,
  );
  await assert.rejects(
    wsClient(fetchStub).websocketRegister({ rawQuery: 'q=x&news_type=market' }),
    NewsdataValidationError,
  );
  assert.equal(fetchStub.calls.length, 0, 'nothing may be sent');
});

test('websocketRegister with rawQuery sends its parameters plus news_type=news', async () => {
  const fetchStub = stubFetch([
    mockResponse(200, { status: 'success', results: { registration_id: 'reg-1' } }),
  ]);
  await wsClient(fetchStub).websocketRegister({ rawQuery: 'q=bitcoin&language=en' });
  const { url, method } = fetchStub.calls[0];
  assert.equal(method, 'POST');
  assert.match(url, /q=bitcoin/);
  assert.match(url, /language=en/);
  assert.match(url, /news_type=news/);
});
