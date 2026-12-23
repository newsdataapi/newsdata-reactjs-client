import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NewsDataApiClient, redactApiKey } from '../src/core/client.js';
import {
  NewsdataAuthError,
  NewsdataError,
  NewsdataNetworkError,
  NewsdataRateLimitError,
  NewsdataValidationError,
} from '../src/core/errors.js';

function mockResponse(status, body, headers = {}) {
  return {
    status,
    headers: new Headers(headers),
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

/** A fetch stub that returns queued responses and records called URLs. */
function stubFetch(responses) {
  const calls = [];
  const queue = [...responses];
  const fn = async (url) => {
    calls.push(url);
    const next = queue.shift();
    if (typeof next === 'function') return next();
    return next;
  };
  fn.calls = calls;
  return fn;
}

const ok = (results, extra = {}) => ({ status: 'success', results, ...extra });

test('successful request resolves to the body', async () => {
  const fetchStub = stubFetch([mockResponse(200, ok([{ title: 'a' }]))]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub });
  const res = await client.latestApi({ q: 'x' });
  assert.equal(res.results[0].title, 'a');
  assert.match(fetchStub.calls[0], /apikey=key/);
});

test('401 throws NewsdataAuthError with status code', async () => {
  const fetchStub = stubFetch([
    mockResponse(401, { status: 'error', results: { message: 'bad key' } }),
  ]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub });
  await assert.rejects(client.latestApi({ q: 'x' }), (err) => {
    assert.ok(err instanceof NewsdataAuthError);
    assert.equal(err.statusCode, 401);
    return true;
  });
});

test('429 retries then throws RateLimit with retryAfter', async () => {
  const fetchStub = stubFetch([
    mockResponse(429, { status: 'error' }, { 'retry-after': '0' }),
    mockResponse(429, { status: 'error' }, { 'retry-after': '7' }),
  ]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub, maxRetries: 2, retryBackoff: 1 });
  await assert.rejects(client.latestApi({ q: 'x' }), (err) => {
    assert.ok(err instanceof NewsdataRateLimitError);
    assert.equal(err.retryAfter, 7);
    return true;
  });
  assert.equal(fetchStub.calls.length, 2);
});

test('5xx is retried then succeeds', async () => {
  const fetchStub = stubFetch([
    mockResponse(503, { status: 'error' }),
    mockResponse(200, ok([{ title: 'recovered' }])),
  ]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub, maxRetries: 3, retryBackoff: 1 });
  const res = await client.latestApi({ q: 'x' });
  assert.equal(res.results[0].title, 'recovered');
  assert.equal(fetchStub.calls.length, 2);
});

test('scroll merges results across pages', async () => {
  const fetchStub = stubFetch([
    mockResponse(200, ok([{ id: 1 }, { id: 2 }], { nextPage: 'p2', totalResults: 3 })),
    mockResponse(200, ok([{ id: 3 }], { nextPage: null, totalResults: 3 })),
  ]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub, paginationDelay: 0 });
  const merged = await client.latestApi({ q: 'x', scroll: true });
  assert.equal(merged.results.length, 3);
  assert.equal(merged.nextPage, null);
  assert.match(fetchStub.calls[1], /page=p2/);
});

test('scroll honors maxResult', async () => {
  const fetchStub = stubFetch([
    mockResponse(200, ok([{ id: 1 }, { id: 2 }], { nextPage: 'p2' })),
  ]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub, paginationDelay: 0 });
  const merged = await client.latestApi({ q: 'x', scroll: true, maxResult: 1 });
  assert.equal(merged.results.length, 1);
});

test('paginate yields one response per page', async () => {
  const fetchStub = stubFetch([
    mockResponse(200, ok([{ id: 1 }], { nextPage: 'p2' })),
    mockResponse(200, ok([{ id: 2 }], { nextPage: null })),
  ]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub, paginationDelay: 0 });
  const pages = [];
  for await (const page of client.latestApi({ q: 'x', paginate: true })) {
    pages.push(page);
  }
  assert.equal(pages.length, 2);
  assert.equal(pages[1].results[0].id, 2);
});

test('paginate stops at maxPages', async () => {
  const fetchStub = stubFetch([
    mockResponse(200, ok([{ id: 1 }], { nextPage: 'p2' })),
    mockResponse(200, ok([{ id: 2 }], { nextPage: 'p3' })),
    mockResponse(200, ok([{ id: 3 }], { nextPage: 'p4' })),
  ]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub, paginationDelay: 0 });
  let count = 0;
  for await (const _page of client.latestApi({ q: 'x', paginate: true, maxPages: 2 })) count += 1;
  assert.equal(count, 2);
});

// Caps that are not positive whole numbers; null / absent means no cap.
const BAD_CAPS = [0, -1, 2.5, NaN, Infinity, '10', true];

test('scroll rejects a bad maxResult before any request', async () => {
  for (const maxResult of BAD_CAPS) {
    const fetchStub = stubFetch([
      mockResponse(200, ok([{ id: 1 }, { id: 2 }], { nextPage: 'p2' })),
      mockResponse(200, ok([{ id: 3 }], { nextPage: null })),
    ]);
    const client = new NewsDataApiClient('key', { fetch: fetchStub, paginationDelay: 0 });
    await assert.rejects(
      client.latestApi({ q: 'x', scroll: true, maxResult }),
      (err) => err instanceof NewsdataValidationError && err.param === 'maxResult',
      `maxResult ${String(maxResult)}`,
    );
    assert.equal(fetchStub.calls.length, 0, `maxResult ${String(maxResult)}`);
  }
});

test('a bad maxResult client default is rejected on scroll, before any request', async () => {
  const fetchStub = stubFetch([mockResponse(200, ok([{ id: 1 }], { nextPage: null }))]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub, maxResult: -1 });
  await assert.rejects(
    client.news({ q: 'x', scroll: true }),
    (err) => err instanceof NewsdataValidationError && err.param === 'maxResult',
  );
  assert.equal(fetchStub.calls.length, 0);
});

test('paginate rejects a bad maxPages before any request', async () => {
  for (const maxPages of BAD_CAPS) {
    const fetchStub = stubFetch([
      mockResponse(200, ok([{ id: 1 }], { nextPage: 'p2' })),
      mockResponse(200, ok([{ id: 2 }], { nextPage: 'p3' })),
      mockResponse(200, ok([{ id: 3 }], { nextPage: null })),
    ]);
    const client = new NewsDataApiClient('key', { fetch: fetchStub, paginationDelay: 0 });
    await assert.rejects(
      async () => {
        for await (const _page of client.latestApi({ q: 'x', paginate: true, maxPages })) {
          // drain
        }
      },
      (err) => err instanceof NewsdataValidationError && err.param === 'maxPages',
      `maxPages ${String(maxPages)}`,
    );
    assert.equal(fetchStub.calls.length, 0, `maxPages ${String(maxPages)}`);
  }
});

test('a null cap means no cap', async () => {
  const fetchStub = stubFetch([
    mockResponse(200, ok([{ id: 1 }], { nextPage: 'p2' })),
    mockResponse(200, ok([{ id: 2 }], { nextPage: null })),
  ]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub, paginationDelay: 0 });
  const merged = await client.latestApi({ q: 'x', scroll: true, maxResult: null });
  assert.equal(merged.results.length, 2);
});

test('empty/whitespace apiKey is rejected', () => {
  assert.throws(() => new NewsDataApiClient(''));
});

test('a fetch option that is not a function throws NewsdataError', () => {
  assert.throws(
    () => new NewsDataApiClient('key', { fetch: 'not-a-function' }),
    (err) => err instanceof NewsdataError
      && err.message === 'No fetch implementation available; pass a fetch function as options.fetch.',
  );
});

test('redactApiKey hides the key', () => {
  assert.equal(
    redactApiKey('https://newsdata.io/api/1/latest?apikey=SECRET&q=foo'),
    'https://newsdata.io/api/1/latest?apikey=REDACTED&q=foo',
  );
});

// A 429 covers a burst limit, a rate limit, exhausted API credits, and a
// full set of real-time registrations. Only the first two are worth retrying.
for (const code of ['ApiLimitExceeded', 'ApiKeyLimitExceeded', 'RegistrationLimitExceeded']) {
  test(`429 with ${code} is not retried`, async () => {
    const body = { status: 'error', results: { message: 'limit', code } };
    const fetchStub = stubFetch([
      mockResponse(429, body), mockResponse(429, body), mockResponse(429, body),
    ]);
    const client = new NewsDataApiClient('key', {
      fetch: fetchStub, retryBackoff: 1, retryBackoffMax: 1,
    });

    await assert.rejects(
      () => client.latestApi({ q: 'x' }),
      (err) => {
        assert.ok(err instanceof NewsdataRateLimitError, `got ${err.name}`);
        assert.deepEqual(err.responseBody, body);
        return true;
      },
    );
    assert.equal(fetchStub.calls.length, 1, 'exhausted quota must not retry');
  });
}

test('429 without a quota code still retries', async () => {
  const fetchStub = stubFetch([
    mockResponse(429, { status: 'error', results: { message: 'slow', code: 'RateLimitExceeded' } }),
    mockResponse(200, ok([{ title: 'recovered' }])),
  ]);
  const client = new NewsDataApiClient('key', {
    fetch: fetchStub, retryBackoff: 1, retryBackoffMax: 1,
  });

  const res = await client.latestApi({ q: 'x' });
  assert.equal(res.results[0].title, 'recovered');
  assert.equal(fetchStub.calls.length, 2);
});

/** Settle `promise`, or reject after `ms` so a hang fails the test instead of stalling it. */
function within(ms, promise) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`still pending after ${ms}ms`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

// ---- 429 Retry-After --------------------------------------------------------

test('429 with a Retry-After longer than retryBackoffMax rejects at once', async () => {
  const fetchStub = stubFetch([
    mockResponse(
      429,
      { status: 'error', results: { message: 'slow down', code: 'RateLimitExceeded' } },
      { 'retry-after': '615' },
    ),
    mockResponse(200, ok([{ title: 'too late' }])),
  ]);
  // Default retryBackoffMax: 60 s.
  const client = new NewsDataApiClient('key', { fetch: fetchStub });

  const started = Date.now();
  await assert.rejects(within(2_000, client.latestApi({ q: 'x' })), (err) => {
    assert.ok(err instanceof NewsdataRateLimitError, `got ${err.name}: ${err.message}`);
    assert.equal(err.retryAfter, 615);
    return true;
  });
  assert.equal(fetchStub.calls.length, 1, 'the 615 s wait is left to the caller');
  assert.ok(Date.now() - started < 1_000);
});

test('429 with Retry-After 0 waits one second before retrying', async () => {
  const fetchStub = stubFetch([
    mockResponse(429, { status: 'error' }, { 'retry-after': '0' }),
    mockResponse(200, ok([{ title: 'recovered' }])),
  ]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub });

  const started = Date.now();
  const res = await client.latestApi({ q: 'x' });
  const waited = Date.now() - started;
  assert.equal(res.results[0].title, 'recovered');
  assert.equal(fetchStub.calls.length, 2);
  assert.ok(waited >= 990, `retried after ${waited}ms; Retry-After + 1 s expected`);
});

// ---- the timeout covers the response body ---------------------------------

test('a response body that never arrives times out as a network error', async () => {
  const fetchStub = stubFetch([
    { status: 200, headers: new Headers(), text: () => new Promise(() => {}) },
  ]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub, timeout: 50, maxRetries: 1 });

  await assert.rejects(within(2_000, client.latestApi({ q: 'x' })), (err) => {
    assert.ok(err instanceof NewsdataNetworkError, `got ${err.name}: ${err.message}`);
    return true;
  });
});

test('a failed body read is retried, then reported as a network error', async () => {
  const broken = () => ({
    status: 200,
    headers: new Headers(),
    text: async () => { throw new TypeError('terminated'); },
  });
  const fetchStub = stubFetch([broken, broken]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub, maxRetries: 2, retryBackoff: 1 });

  await assert.rejects(client.latestApi({ q: 'x' }), (err) => {
    assert.ok(err instanceof NewsdataNetworkError, `got ${err.name}: ${err.message}`);
    assert.match(err.message, /terminated/);
    return true;
  });
  assert.equal(fetchStub.calls.length, 2, 'the failed body read should be retried');
});

// ---- validation errors reject; they are never thrown synchronously --------

test('validation errors reject the returned promise instead of throwing', async () => {
  const fetchStub = stubFetch([]);
  const client = new NewsDataApiClient('key', { fetch: fetchStub });
  const calls = {
    'news size=abc': () => client.news({ size: 'abc' }),
    'latestApi mutex': () => client.latestApi({ q: 'a', qInTitle: 'b' }),
    'countApi without dates': () => client.countApi({ q: 'x' }),
    'scroll mode': () => client.news({ size: 'abc', scroll: true }),
    'sources unknown param': () => client.sources({ bogus: 'x' }),
    'sourcesApi unknown param': () => client.sourcesApi({ bogus: 'x' }),
    'websocketRegisterNews date filter': () => client.websocketRegisterNews({ from_date: '2026-01-01' }),
    'websocketRegisterMarket category': () => client.websocketRegisterMarket({ category: 'business' }),
    'websocketDelete empty id': () => client.websocketDelete(''),
  };
  for (const [name, call] of Object.entries(calls)) {
    let promise;
    assert.doesNotThrow(() => { promise = call(); }, `${name} threw synchronously`);
    await assert.rejects(promise, NewsdataValidationError, name);
  }
  assert.equal(fetchStub.calls.length, 0, 'nothing may be sent');
});

test('null params are treated as no params', async () => {
  const methods = [
    'latestApi', 'news', 'countNews', 'sourcesApi', 'sources', 'websocketRegisterNews',
    'websocketRegisterMarket',
  ];
  const fetchStub = stubFetch(methods.map(() => mockResponse(200, ok([]))));
  const client = new NewsDataApiClient('key', { fetch: fetchStub });
  for (const method of methods) {
    let promise;
    assert.doesNotThrow(() => { promise = client[method](null); }, `${method} threw synchronously`);
    await promise;
  }
  assert.equal(fetchStub.calls.length, methods.length);
  for (const url of fetchStub.calls) {
    const query = [...new URL(url).searchParams.keys()];
    assert.deepEqual(query, ['apikey'], url);
  }
});

test('in paginate mode a validation error is thrown by the first next()', async () => {
  const client = new NewsDataApiClient('key', { fetch: stubFetch([]) });
  for (const params of [{ size: 'abc', paginate: true }, { scroll: true, paginate: true }]) {
    let pages;
    assert.doesNotThrow(() => { pages = client.news(params); });
    await assert.rejects(pages.next(), NewsdataValidationError);
  }
});
