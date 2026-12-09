// The React layer — NewsDataProvider, the query hooks and useNewsStream —
// rendered with react-test-renderer (no DOM needed).
//
// react-test-renderer 18 never double-invokes effects under <StrictMode>, so
// the StrictMode behavior of the hooks cannot be tested here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import TestRenderer from 'react-test-renderer';
import { NewsDataApiClient } from '../src/core/client.js';
import { NewsdataValidationError, NewsdataWebSocketAuthError } from '../src/core/errors.js';
import { NewsDataProvider, useNewsDataClient } from '../src/react/context.js';
import * as hooks from '../src/react/hooks.js';
import { useNewsDataQuery } from '../src/react/hooks.js';
import { useNewsStream } from '../src/react/useNewsStream.js';

const { act } = TestRenderer;
// Tells React this is a test environment, where updates are wrapped in act().
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A client stand-in whose `news()` returns a promise the test settles. */
function controllableClient() {
  const calls = [];
  const pending = [];
  return {
    calls,
    pending,
    client: {
      news(params) {
        calls.push(params);
        const d = deferred();
        pending.push(d);
        return d.promise;
      },
    },
  };
}

function okFetch() {
  const calls = [];
  const fn = async (url) => {
    calls.push(url);
    return {
      status: 200,
      headers: new Headers(),
      text: async () => JSON.stringify({ status: 'success', total_results: 0, results: [] }),
    };
  };
  fn.calls = calls;
  return fn;
}

const noHttp = async () => { throw new Error('no HTTP request expected'); };

/** A WebSocket stand-in whose events the test fires by hand. */
function manualWebSocket() {
  const instances = [];
  class FakeWebSocket {
    constructor(url) {
      this.url = url;
      this.listeners = new Map();
      this.closed = false;
      instances.push(this);
    }

    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }

    emit(type, event) {
      for (const fn of this.listeners.get(type) ?? []) fn(event);
    }

    open() { this.emit('open', {}); }

    message(data) { this.emit('message', { data: JSON.stringify(data) }); }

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

const batch = (...titles) => ({
  status: 'success',
  total_results: titles.length,
  results: titles.map((title) => ({ article_id: title, title })),
});

const titlesOf = (articles) => articles.map((a) => a.title);

// ---- NewsDataProvider -----------------------------------------------------

test('NewsDataProvider keeps one client when re-rendered with an equal inline options object', async () => {
  const fetchStub = okFetch();
  const clients = new Set();
  function Probe() {
    clients.add(useNewsDataClient());
    useNewsDataQuery('news', { q: 'x' });
    return null;
  }
  // A new but equal options object on every render, as in the README.
  const app = () => createElement(
    NewsDataProvider,
    { apiKey: 'key', options: { timeout: 10_000, maxRetries: 3, fetch: fetchStub } },
    createElement(Probe),
  );

  let renderer;
  await act(async () => { renderer = TestRenderer.create(app()); });
  await act(async () => { renderer.update(app()); });
  await act(async () => { renderer.update(app()); });

  assert.equal(clients.size, 1, 'parent re-renders must not rebuild the client');
  assert.equal(fetchStub.calls.length, 1, 'parent re-renders must not refetch');
  await act(async () => { renderer.unmount(); });
});

test('NewsDataProvider builds a new client when an option value changes', async () => {
  const fetchStub = okFetch();
  const clients = new Set();
  function Probe() {
    clients.add(useNewsDataClient());
    return null;
  }
  const app = (timeout) => createElement(
    NewsDataProvider,
    { apiKey: 'key', options: { timeout, fetch: fetchStub } },
    createElement(Probe),
  );

  let renderer;
  await act(async () => { renderer = TestRenderer.create(app(10_000)); });
  await act(async () => { renderer.update(app(5_000)); });

  assert.equal(clients.size, 2);
  await act(async () => { renderer.unmount(); });
});

// ---- useNewsDataQuery -----------------------------------------------------

test('refetch: an older response that arrives last does not overwrite newer data', async () => {
  const fake = controllableClient();
  let hook;
  function Probe() {
    hook = useNewsDataQuery('news', { q: 'x' }, { enabled: false });
    return null;
  }
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(NewsDataProvider, { client: fake.client }, createElement(Probe)));
  });

  let first;
  let second;
  await act(async () => {
    first = hook.refetch();
    second = hook.refetch();
  });
  await act(async () => {
    fake.pending[1].resolve({ request: 'second' });
    await second;
  });
  await act(async () => {
    fake.pending[0].resolve({ request: 'first' });
    await first;
  });

  assert.deepEqual(hook.data, { request: 'second' });
  assert.equal(hook.isLoading, false);
  await act(async () => { renderer.unmount(); });
});

test('a refetch for old params cannot overwrite the result for new params', async () => {
  const fake = controllableClient();
  let hook;
  function Probe({ q }) {
    hook = useNewsDataQuery('news', { q });
    return null;
  }
  const app = (q) => createElement(NewsDataProvider, { client: fake.client }, createElement(Probe, { q }));

  let renderer;
  let refetched;
  await act(async () => { renderer = TestRenderer.create(app('bitcoin')); });
  await act(async () => { refetched = hook.refetch(); });
  await act(async () => { renderer.update(app('india')); });
  assert.deepEqual(fake.calls.map((p) => p.q), ['bitcoin', 'bitcoin', 'india']);

  // The new params' response arrives first; the old ones straggle in after.
  await act(async () => { fake.pending[2].resolve({ q: 'india' }); });
  assert.deepEqual(hook.data, { q: 'india' });
  await act(async () => {
    fake.pending[1].resolve({ q: 'bitcoin (refetch)' });
    await refetched;
  });
  await act(async () => { fake.pending[0].resolve({ q: 'bitcoin (mount)' }); });

  assert.deepEqual(hook.data, { q: 'india' });
  await act(async () => { renderer.unmount(); });
});

test('refetch: a client that throws synchronously leaves isLoading false and rejects', async () => {
  const client = {
    news() { throw new NewsdataValidationError('size must be an integer', 'size'); },
  };
  let hook;
  function Probe() {
    hook = useNewsDataQuery('news', { size: 'abc' }, { enabled: false });
    return null;
  }
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(NewsDataProvider, { client }, createElement(Probe)));
  });

  let returned;
  await act(async () => {
    assert.doesNotThrow(() => { returned = hook.refetch(); });
    await returned.catch(() => {});
  });
  await assert.rejects(returned, NewsdataValidationError);
  assert.equal(hook.isLoading, false);
  assert.ok(hook.error instanceof NewsdataValidationError);
  await act(async () => { renderer.unmount(); });
});

test('refetch with invalid params on the real client sets the error and stops loading', async () => {
  const client = new NewsDataApiClient('key', { fetch: noHttp });
  let hook;
  function Probe() {
    hook = useNewsDataQuery('news', { size: 'abc' }, { enabled: false });
    return null;
  }
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(NewsDataProvider, { client }, createElement(Probe)));
  });

  let returned;
  await act(async () => {
    assert.doesNotThrow(() => { returned = hook.refetch(); });
    await returned.catch(() => {});
  });
  await assert.rejects(returned, NewsdataValidationError);
  assert.equal(hook.isLoading, false);
  assert.ok(hook.error instanceof NewsdataValidationError);
  await act(async () => { renderer.unmount(); });
});

test('a query hook with paginate: true sets a validation error and sends no request', async () => {
  const fetch = okFetch();
  const client = new NewsDataApiClient('key', { fetch, paginationDelay: 0 });
  let hook;
  function Probe() {
    hook = useNewsDataQuery('news', { q: 'x', paginate: true });
    return null;
  }
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(NewsDataProvider, { client }, createElement(Probe)));
  });

  assert.equal(hook.data, null);
  assert.equal(hook.isLoading, false);
  assert.ok(hook.error instanceof NewsdataValidationError);
  assert.equal(hook.error.param, 'paginate');
  assert.match(hook.error.message, /paginate/);

  let returned;
  await act(async () => {
    returned = hook.refetch();
    await returned.catch(() => {});
  });
  await assert.rejects(returned, NewsdataValidationError);
  assert.equal(fetch.calls.length, 0);
  await act(async () => { renderer.unmount(); });
});

test('a query hook with paginate: false fetches as usual', async () => {
  const fetch = okFetch();
  const client = new NewsDataApiClient('key', { fetch, paginationDelay: 0 });
  let hook;
  function Probe() {
    hook = useNewsDataQuery('news', { q: 'x', paginate: false });
    return null;
  }
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(NewsDataProvider, { client }, createElement(Probe)));
  });

  assert.equal(hook.error, null);
  assert.equal(hook.isLoading, false);
  assert.equal(hook.data.status, 'success');
  assert.equal(fetch.calls.length, 1);
  await act(async () => { renderer.unmount(); });
});

// Every exported query hook (all but the generic ones).
const QUERY_HOOKS = Object.entries(hooks)
  .filter(([name]) => name.startsWith('use') && name !== 'useNewsDataQuery');

/** Render one query hook with `params`; report the settled state and requests sent. */
async function settledHook(useHook, params) {
  const fetch = okFetch();
  const client = new NewsDataApiClient('key', { fetch, paginationDelay: 0 });
  let hook;
  function Probe() {
    hook = useHook(params);
    return null;
  }
  let renderer;
  await act(async () => {
    renderer = TestRenderer.create(createElement(NewsDataProvider, { client }, createElement(Probe)));
  });
  const outcome = {
    isLoading: hook.isLoading,
    error: hook.error && hook.error.constructor.name,
    status: hook.data && hook.data.status,
    requests: fetch.calls.length,
  };
  await act(async () => { renderer.unmount(); });
  return outcome;
}

test('every query hook treats null params like absent params', async () => {
  assert.equal(QUERY_HOOKS.length, 15);
  for (const [name, useHook] of QUERY_HOOKS) {
    const withNull = await settledHook(useHook, null);
    assert.notEqual(withNull.error, 'TypeError', name);
    assert.deepEqual(withNull, await settledHook(useHook, undefined), name);
  }
  // Sanity: null params fetch on a plain endpoint.
  assert.deepEqual(
    await settledHook(hooks.useNews, null),
    { isLoading: false, error: null, status: 'success', requests: 1 },
  );
});

// ---- useNewsStream --------------------------------------------------------

function renderStream(registrationId, FakeWebSocket) {
  const client = new NewsDataApiClient('key', { fetch: noHttp });
  const state = { hook: null, renderer: null };
  function Probe({ id }) {
    state.hook = useNewsStream(id, { WebSocket: FakeWebSocket });
    return null;
  }
  state.app = (id) => createElement(NewsDataProvider, { client }, createElement(Probe, { id }));
  return state;
}

test('useNewsStream: isConnected is true once the socket opens and false while reconnecting', async () => {
  const FakeWebSocket = manualWebSocket();
  const s = renderStream('reg-1', FakeWebSocket);
  await act(async () => { s.renderer = TestRenderer.create(s.app('reg-1')); });
  const socket = FakeWebSocket.instances[0];
  assert.equal(s.hook.isConnected, false, 'not connected before the handshake');

  await act(async () => { socket.open(); });
  assert.equal(s.hook.isConnected, true, 'connected as soon as the socket opens, before any news');

  await act(async () => { socket.drop(1006); });
  assert.equal(s.hook.isConnected, false, 'false while waiting to reconnect');
  assert.equal(s.hook.error, null, 'a transient drop is not an error');
  await act(async () => { s.renderer.unmount(); });
});

test("useNewsStream: switching registrationId drops the previous query's articles", async () => {
  const FakeWebSocket = manualWebSocket();
  const s = renderStream('reg-1', FakeWebSocket);
  await act(async () => { s.renderer = TestRenderer.create(s.app('reg-1')); });
  await act(async () => {
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.message(batch('one', 'two'));
  });
  assert.deepEqual(titlesOf(s.hook.articles), ['one', 'two']);

  await act(async () => { s.renderer.update(s.app('reg-2')); });
  assert.deepEqual(s.hook.articles, [], 'the old query’s articles must go with the old id');
  assert.equal(s.hook.latest, null);

  await act(async () => {
    const socket = FakeWebSocket.instances[1];
    socket.open();
    socket.message(batch('three'));
  });
  assert.match(FakeWebSocket.instances[1].url, /registration_id=reg-2/);
  assert.deepEqual(titlesOf(s.hook.articles), ['three']);
  await act(async () => { s.renderer.unmount(); });
});

test('useNewsStream: a refused stream reports the server message and adds no articles', async () => {
  const FakeWebSocket = manualWebSocket();
  const s = renderStream('reg-1', FakeWebSocket);
  await act(async () => { s.renderer = TestRenderer.create(s.app('reg-1')); });
  const frame = {
    status: 'error',
    results: { message: 'Your API key is invalid or the registration was not found.', code: 'Unauthorized' },
  };
  await act(async () => {
    const socket = FakeWebSocket.instances[0];
    socket.open();
    socket.message(frame);
    socket.drop(1008, 'Unauthorized');
  });

  assert.ok(s.hook.error instanceof NewsdataWebSocketAuthError, `got ${s.hook.error?.name}`);
  assert.equal(s.hook.error.message, frame.results.message);
  assert.equal(s.hook.error.code, 'Unauthorized');
  assert.deepEqual(s.hook.articles, []);
  assert.equal(s.hook.isConnected, false);
  await act(async () => { s.renderer.unmount(); });
});
