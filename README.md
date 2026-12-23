<div align="center">

![Newsdata.io logo](https://raw.githubusercontent.com/newsdataapi/newsdata-reactjs-client/main/newsdata-logo.png)

# Newsdata.io React.js Client

[![npm version](https://img.shields.io/npm/v/newsdataapi?logo=npm&color=cb3837)](https://www.npmjs.com/package/newsdataapi)
[![npm downloads](https://img.shields.io/npm/dm/newsdataapi?color=cb3837)](https://www.npmjs.com/package/newsdataapi)
[![CI](https://img.shields.io/github/actions/workflow/status/newsdataapi/newsdata-reactjs-client/ci.yml?branch=main&logo=github&label=CI)](https://github.com/newsdataapi/newsdata-reactjs-client/actions/workflows/ci.yml)
[![React](https://img.shields.io/badge/react-%3E%3D18-61dafb?logo=react)](https://react.dev)
[![License](https://img.shields.io/badge/license-MIT-blue)](./LICENSE)
[![OpenAPI](https://img.shields.io/badge/OpenAPI-3.1-85EA2D)](https://newsdata.io/openapi.json)

</div>

Official **React hooks SDK** for the [Newsdata.io](https://newsdata.io) News
API. Drop-in API v2 hooks — `useNews`, `useMarket`, `useCrypto`, `useSources`,
`useCountNews`, … and `useNewsStream` for real-time news — plus a
`<NewsDataProvider>` to share one client; the v1 hooks are still included.
Built on a proven core — validation, typed errors, retries with exponential
backoff — and ships TypeScript definitions. Response `results` is typed
`unknown` and stream articles `object`, so in TypeScript cast or narrow them
to your article shape.

Zero runtime dependencies, no build step, React 18+ as a peer dependency.

## Installation

```bash
npm install newsdataapi
# react is a peer dependency
npm install react
```

## Quickstart

```jsx
import { NewsDataProvider, useNews } from 'newsdataapi';

function Headlines() {
  const { data, error, isLoading } = useNews({
    q: 'bitcoin',
    country: ['us', 'gb'],
    language: 'en',
  });

  if (isLoading) return <p>Loading…</p>;
  if (error) return <p>Error: {error.message}</p>;

  return (
    <ul>
      {data.results.map((article) => (
        <li key={article.id}>
          <a href={article.url}>{article.title}</a>
        </li>
      ))}
    </ul>
  );
}

export default function App() {
  return (
    <NewsDataProvider apiKey={import.meta.env.VITE_NEWSDATA_API_KEY}>
      <Headlines />
    </NewsDataProvider>
  );
}
```

The key comes from a Vite env variable: put `VITE_NEWSDATA_API_KEY=…` in
`.env.local`, which the Vite template keeps out of git. In Next.js, use
`process.env.NEXT_PUBLIC_NEWSDATA_API_KEY` instead. Either way the value is
built into the page's JavaScript, so anyone who loads the page can read the
key. Without a key, `NewsDataProvider` throws a `NewsdataValidationError`
while rendering.

In a Next.js App Router project, pages and layouts are Server Components by
default, and hooks and context need a Client Component: put `'use client'` at
the top of this file, before the imports.

## Hooks

The API has two versions. v2 is the current one; the v1 hooks keep working
unchanged.

### v2

| Hook | Endpoint | Notes |
|------|----------|-------|
| `useNews(params)` | `/2/news` | Latest news, or historical with `from_date` / `to_date` |
| `useMarket(params)` | `/2/market` | Market / financial news |
| `useCrypto(params)` | `/2/crypto` | Cryptocurrency news |
| `useSources(params)` | `/2/sources` | Available sources (single page) |
| `useCountNews(params)` | `/2/count/news` | News counts per time interval (overall count in `total_results`) |
| `useCountMarket(params)` | `/2/count/market` | Market counts per time interval (overall count in `total_results`) |
| `useCountCrypto(params)` | `/2/count/crypto` | Crypto counts per time interval (overall count in `total_results`) |
| `useNewsStream(registrationId)` | `wss://ws.newsdata.io/ws/event` | Real-time stream ([below](#real-time-news-websocket)) |

v2 renames the filter vocabulary to snake_case and folds the four domain
filters into two:

| v1 | v2 |
|----|----|
| `qInTitle`, `qInMeta` | `q_in_title`, `q_in_meta` |
| `excludecountry`, `excludecategory`, `excludelanguage` | `exclude_country`, `exclude_category`, `exclude_language` |
| `domain`, `domainurl`, `excludedomain`, `excludedomainurl` | `source_url`, `exclude_source_url` |
| `prioritydomain` | `source_priority` |
| `full_content` | `content` |
| `removeduplicate`, `excludefield` | `remove_duplicate`, `exclude_field` |

`coin` and `market_id` keep their names. v2 responses carry `total_results`
and `next_page` where v1 carries `totalResults` and `nextPage`.

```jsx
const { data, error, isLoading } = useNews({
  q_in_title: 'tesla',
  source_url: 'bbc.com',
  content: true,
});
// data.total_results, data.next_page
```

There is no `/2/archive` — `useNews` covers historical news through
`from_date` / `to_date`.

### Hook shape

Every hook has the same shape:

```ts
const { data, error, isLoading, refetch } = useNews(params, options);
```

- **`data`** — the API response (`null` until the first fetch resolves)
- **`error`** — a typed `NewsdataError` (`null` on success)
- **`isLoading`** — `true` while a request is in flight
- **`refetch()`** — re-run the request; returns the underlying `Promise`. Only
  the newest request (a refetch or a params change) updates the state, so a
  slow older response never overwrites newer data.

A hook makes one request; the news and count hooks also take `scroll: true`,
which merges every page. No hook takes `paginate`: that sets `error` to a
`NewsdataValidationError` and sends no request. To page, call the client from
`useNewsDataClient()`.

### v1

| Hook | Endpoint | Notes |
|------|----------|-------|
| `useLatestNews(params)` | `/1/latest` | Latest news |
| `useArchiveNews(params)` | `/1/archive` | Historical news |
| `useNewsSources(params)` | `/1/sources` | Available sources (single page) |
| `useCryptoNews(params)` | `/1/crypto` | Cryptocurrency news |
| `useMarketNews(params)` | `/1/market` | Market / financial news |
| `useNewsCount(params)` | `/1/count` | News counts: one total, or one count per time interval when `interval` is set (requires `from_date`, `to_date`) |
| `useCryptoCount(params)` | `/1/crypto/count` | Crypto counts: one total, or one count per time interval when `interval` is set (requires `from_date`, `to_date`) |
| `useMarketCount(params)` | `/1/market/count` | Market counts: one total, or one count per time interval when `interval` is set (requires `from_date`, `to_date`) |

### `options`

```ts
useNews(params, { enabled: false })  // skip the request until enabled
```

`options.enabled` (default `true`) defers fetching — handy when params aren't
ready (e.g. waiting on user input).

### Parameter values

Values can be a single string or an **array of strings** (sent comma-joined),
and parameter names are case-insensitive — `q_in_title` and `Q_IN_TITLE` are
equivalent. Names are lowercased before validation, so the v2 hooks need the
snake_case names: `qInTitle` becomes `qintitle`, which only the v1 hooks accept.

```js
useNews({ country: ['us', 'gb'], language: 'en', size: 20 });
```

Inline param objects are safe — the hook compares by **value**, not reference,
so re-renders only re-fetch when the values change.

## Real-time news (WebSocket)

The real-time service is part of API v2, so its articles and envelopes use the
v2 layout: a news registration streams articles laid out like `news()` results,
a market registration articles laid out like `market()` results, with
`market_id` and `ticker` and no `category` or `ai.region`. `useNewsStream`
opens a real-time connection for a **registered query** and accumulates the
matching articles. Register the query first — the
returned `registration_id` identifies it from then on:

```jsx
import { useEffect, useState } from 'react';
import { useNewsDataClient, useNewsStream } from 'newsdataapi';

function BitcoinTicker() {
  const client = useNewsDataClient();
  const [registrationId, setRegistrationId] = useState(null);
  const [registerError, setRegisterError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    client.websocketRegisterNews({ q: 'bitcoin', language: 'en' })
      .then(({ results }) => {
        if (!cancelled) setRegistrationId(results.registration_id);
      })
      .catch((err) => {
        if (cancelled) return;
        // Already registered (a remount, a page reload, StrictMode): the API
        // answers 409 with the existing id, so reuse it.
        const existingId = err?.responseBody?.results?.registration_id;
        if (existingId) setRegistrationId(existingId);
        else setRegisterError(err);
      });
    return () => { cancelled = true; };
  }, [client]);

  // A falsy id defers connecting until registration resolves.
  const { articles, error, isConnected } = useNewsStream(registrationId);

  if (registerError) return <p>Could not register: {registerError.message}</p>;
  if (error) return <p>Stream error: {error.message}</p>;

  return (
    <>
      <p>{isConnected ? 'live' : 'connecting…'}</p>
      <ul>
        {articles.map((a) => <li key={a.id}>{a.title}</li>)}
      </ul>
    </>
  );
}
```

Registrations persist on the account — they are not tied to the component —
and every plan allows only so many. Delete one you no longer need with
`websocketDelete(registrationId)`.

A runnable version is in [`examples/stream.jsx`](examples/stream.jsx); render it
as `<App type="market" />` to stream a financial-market query instead.

The hook returns `{ articles, latest, error, isConnected }`. Articles
accumulate **newest first** and are capped at `maxArticles` (default 100) so a
long-lived stream can't grow without bound; switching to another
`registrationId` starts from an empty list. The connection opens on mount,
closes on unmount, and reconnects through a capped exponential backoff.
`isConnected` is `true` while a connection is open and `false` while
connecting or reconnecting.

```jsx
const { articles, latest } = useNewsStream(registrationId, {
  enabled: true,      // defer connecting when false
  maxArticles: 100,   // cap on retained articles
  reconnect: true,    // auto-reconnect on transient drops
});
```

`error` is set for a permanent rejection — bad API key or unknown `registration_id`,
missing market access (for a market registration), exhausted API credits, or
too many simultaneous devices — which surfaces as `NewsdataWebSocketAuthError` and is **not** retried.

When it refuses a connection, the server accepts the handshake, sends one error
response — `{"status":"error","results":{"message":"…","code":"…"}}` — and
closes. That response is never added to `articles`: it becomes the error,
whose `message` is the server's explanation, `code` its error code and
`responseBody` the whole response. Close code **1008** is permanent; its reason
is the bare code: `Unauthorized` or `InvalidRequest` (bad key, unknown
`registration_id`, or no market access for a market registration),
`ApiLimitExceeded` or `ApiKeyLimitExceeded` (credits used
up), `DeviceLimitExceeded` (more than 5 devices on one `registration_id`).
Every other close code — `1011` (server error) and `1013` (the client read too
slowly) included — is transient and reconnects.

**Each delivered article consumes 1 API credit per connected device.**

Transient drops reconnect silently and leave `error` null.

Managing registered queries goes through the client:
`websocketRegisterNews(params)`, `websocketRegisterMarket(params)`,
`websocketFetch()`, and `websocketDelete(registrationId)`.

`websocketRegisterNews` takes the same filter parameters as `news()`, under the
same v2 names (`q`, `q_in_title`, `country`, `exclude_country`, `source_url`,
`content`, `exclude_field`, `timezone`, …) — the date, paging and sorting
filters, `id` and `url` don't apply to a standing query.

For financial-market news, `websocketRegisterMarket` takes the filters of
`market()` the same way — `market_id` included (listing ids such as
`aapl-us-vy`); `category`, `exclude_category` and `region` are not accepted and
reject with a `NewsdataValidationError` before any request. It needs market
access on your plan; without it the server answers 403, which rejects with a
`NewsdataAuthError`:

```js
const { results } = await client.websocketRegisterMarket({ market_id: ['aapl-us-vy', 'msft-us-vy'] });
```

The original `websocketRegister` still registers a news query exactly as
`websocketRegisterNews` does, but it is deprecated: the first call on a page
logs a deprecation warning with `console.warn` (under Node it emits a
`DeprecationWarning` with code `NEWSDATA_WEBSOCKET_REGISTER` instead), and it
will be removed in a future release.

Registering an identical query twice rejects with a `NewsdataApiError` whose
`statusCode` is 409; the existing id is at
`err.responseBody.results.registration_id`.

`websocketFetch()` returns `results` as an array with one entry per query,
carrying its `registration_id`, its `stream_type` (`news` or `market`), the
filters it was registered with (`query`), how many devices are streaming it now
(`active_clients`) and when one last connected (`last_used`, UTC). Once every
registration the plan allows is in use, registering another rejects with a 429
`NewsdataRateLimitError` carrying the code `RegistrationLimitExceeded`; it is
not retried, since only deleting a registration frees a slot.

Outside React, use the same `NewsDataApiWebSocket` class the hook wraps:

```js
import { NewsDataApiWebSocket } from 'newsdataapi';

const ws = new NewsDataApiWebSocket(client, {
  onOpen: () => console.log('connected'),               // optional
  onClose: ({ code, reason }) => console.log('closed', code, reason), // optional
});
for await (const response of ws.stream(registrationId)) {
  console.log(response.results);
}
```

`ws.close()` ends the stream at once, even while it is waiting to reconnect.

## Provider

Two ways to wire it up:

```jsx
// 1. Let the provider construct the client. Options defined outside the
//    component (or with useMemo) keep the same identity on every render.
const clientOptions = { timeout: 10_000, maxRetries: 3 };

<NewsDataProvider apiKey="..." options={clientOptions}>
  <App />
</NewsDataProvider>

// 2. Or pass your own pre-built client (full control over its lifecycle).
import { NewsDataApiClient } from 'newsdataapi';
const client = new NewsDataApiClient(apiKey);

<NewsDataProvider client={client}>
  <App />
</NewsDataProvider>
```

The provider rebuilds the client only when `apiKey` or an option's value
changes: plain values (`timeout`, `maxRetries`, …) compare by value, so an
equal inline `options={{ … }}` is safe too; functions and objects (`fetch`,
`logger`) compare by identity. A rebuilt client refetches every hook and
reopens every stream.

Anywhere inside the provider you can grab the client directly:

```js
import { useNewsDataClient } from 'newsdataapi';

function ExportButton() {
  const client = useNewsDataClient();
  // Historical news: news() with a from_date / to_date range.
  const params = { q: 'x', from_date: '2025-01-01', to_date: '2025-01-31' };
  return <button onClick={() => client.news(params).then(save)}>Export</button>;
}
```

## Errors

All hook errors are instances of the typed hierarchy from the core SDK:

```js
import {
  NewsdataValidationError, NewsdataAuthError, NewsdataRateLimitError,
  NewsdataApiError, NewsdataNetworkError,
} from 'newsdataapi';

if (error instanceof NewsdataRateLimitError) {
  console.log('retry after', error.retryAfter, 'seconds');
}
```

```
NewsdataError                       (catch-all base)
├── NewsdataValidationError         (.param)
├── NewsdataApiError                (.statusCode, .responseBody)
│   ├── NewsdataAuthError           (401 / 403)
│   ├── NewsdataRateLimitError      (429; .retryAfter)
│   │   ├── NewsdataApiLimitExceededError      (account credits gone)
│   │   └── NewsdataApiKeyLimitExceededError   (this key's cap gone)
│   │   (RegistrationLimitExceeded stays on NewsdataRateLimitError —
│   │    real-time registration slots, not credits)
│   └── NewsdataServerError         (5xx)
├── NewsdataNetworkError            (.cause)
└── NewsdataWebSocketError          (real-time stream)
    └── NewsdataWebSocketAuthError  (policy-violation close 1008)
```

Validation errors are raised **before** the request is sent (no API quota
spent) — e.g. setting `q` and `q_in_title` together, an unsupported parameter
for that endpoint, or missing `from_date`/`to_date` on a v1 count endpoint.
They reject the returned promise (with `paginate: true`, the first iteration
throws them); a client method never throws synchronously.

A 429 that can be waited out is retried: the client sleeps for `Retry-After`
plus one second (or the exponential backoff when there is no header). When
`Retry-After` is longer than `retryBackoffMax` (default 60 s) it rejects at
once with `NewsdataRateLimitError` and `retryAfter` set, leaving the wait to
you. In the browser, `Retry-After` is readable only if the API exposes it
through CORS (`Access-Control-Expose-Headers`); otherwise it reads as missing
and the backoff applies.

A 429 that waiting cannot fix is never retried.
`NewsdataApiLimitExceededError` means the account's whole credit pool is
exhausted, `NewsdataApiKeyLimitExceededError` means this one key hit its own
cap while the account may still have credits; both subclass
`NewsdataRateLimitError`. `RegistrationLimitExceeded` is also never retried,
but keeps the plain `NewsdataRateLimitError` class — it is about real-time
registration slots, not credits, and is fixed by deleting a registration.

## Direct client access

You can also use the underlying client without React. Its news and count
methods take two opt-in modes; `sources()`, `sourcesApi()`,
`websocketRegisterNews()` and `websocketRegisterMarket()` return a single
response and reject both:

```js
import { NewsDataApiClient } from 'newsdataapi';

const client = new NewsDataApiClient(apiKey, { timeout: 10_000 });

// scroll: follow next_page cursors and merge.
const merged = await client.news({ q: 'news', scroll: true, maxResult: 200 });

// paginate: async generator, one page at a time.
for await (const page of client.news({ q: 'news', paginate: true, maxPages: 5 })) {
  console.log(page.results.length);
}
```

`maxResult` caps the merged `results` (articles, or count buckets) and
`maxPages` the number of pages. A call without one (or with `null`) uses the
client default; when that is unset or `null` too, there is no cap. Any other
value that is not a positive whole number is rejected with a
`NewsdataValidationError` before any request.

## Upgrading from 1.x

2.0.0 changed the default `baseUrl` from `https://newsdata.io/api/1/` to
`https://newsdata.io/api`: endpoint paths now carry the API version
(`2/news`, `1/latest`, …). If you passed `baseUrl: 'https://newsdata.io/api/1/'`
(or a proxy URL ending in `/1/`), drop the `/1` — the old value now produces
`…/1/1/latest` and a 404.

## Development

```bash
npm install
npm test          # client, hooks, v2, WebSocket, validator, exports; no API key
```

## Related libraries

Official Newsdata.io clients across languages and runtimes:

- **Python** — [newsdataapi/python-client](https://github.com/newsdataapi/python-client) ([PyPI](https://pypi.org/project/newsdataapi/))
- **Node.js** — [newsdataapi/newsdata-nodejs-client](https://github.com/newsdataapi/newsdata-nodejs-client) ([npm](https://www.npmjs.com/package/newsdata-nodejs-client))
- **PHP** — [newsdataapi/php-client](https://github.com/newsdataapi/php-client) ([Packagist](https://packagist.org/packages/newsdataio/newsdataapi))
- **Java** — [newsdataapi/newsdata-java-sdk](https://github.com/newsdataapi/newsdata-java-sdk) ([Maven Central](https://central.sonatype.com/artifact/io.newsdata/newsdataapi))
- **.NET** — [newsdataapi/newsdata-dotnet-sdk](https://github.com/newsdataapi/newsdata-dotnet-sdk) ([NuGet](https://www.nuget.org/packages/Newsdata.Api/))
- **Go** — [newsdataapi/newsdata-go-client](https://github.com/newsdataapi/newsdata-go-client) ([pkg.go.dev](https://pkg.go.dev/github.com/newsdataapi/newsdata-go-client))
- **Dart / Flutter** — [newsdataapi/newsdata-flutter-client](https://github.com/newsdataapi/newsdata-flutter-client) ([pub.dev](https://pub.dev/packages/newsdataapi))
- **MCP Server (AI assistants)** — [newsdataapi/newsdata.io-mcp](https://github.com/newsdataapi/newsdata.io-mcp) ([PyPI](https://pypi.org/project/newsdata-mcp/))

Also see [free news datasets](https://github.com/newsdataapi/newsdata.io-free-datasets) for ML / NLP work.

## License

[MIT](./LICENSE)
