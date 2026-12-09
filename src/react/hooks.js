// React hooks for each Newsdata.io endpoint.
//
// All hooks share the same shape:
//
//   const { data, error, isLoading, refetch } = useNews(params, options);
//
//   data       — the API response (null until the first fetch resolves)
//   error      — thrown error from the client (null when the request succeeded)
//   isLoading  — true while a request is in flight (and before the first one
//                resolves; false once disabled)
//   refetch()  — re-run the request; returns the same promise the underlying
//                method returns, so you can `await` it. Only the newest
//                request (refetch or param change) updates the state.
//
// `options.enabled` (default true) defers fetching, useful when params aren't
// ready yet (e.g. waiting on user input). When false, no request is made and
// `isLoading` is false.
//
// Params are compared via JSON serialization, so passing inline objects is
// safe — re-renders only re-fetch when the *values* change.

import { useCallback, useEffect, useRef, useState } from 'react';
import { NewsdataValidationError } from '../core/errors.js';
import { useNewsDataClient } from './context.js';

const ENDPOINT_METHODS = [
  // v1
  'latestApi',
  'archiveApi',
  'cryptoApi',
  'sourcesApi',
  'marketApi',
  'countApi',
  'cryptoCountApi',
  'marketCountApi',
  // v2
  'news',
  'market',
  'crypto',
  'sources',
  'countNews',
  'countMarket',
  'countCrypto',
];

/**
 * Generic factory: returns a hook that calls `client[methodName](params)`.
 * The exported `useNews`, `useMarket`, etc. are just convenience wrappers around this.
 *
 * @param {string} methodName  One of {@link ENDPOINT_METHODS}.
 */
export function createNewsDataHook(methodName) {
  if (!ENDPOINT_METHODS.includes(methodName)) {
    throw new Error(`Unknown NewsDataApiClient method: ${methodName}`);
  }
  return function useNewsDataEndpoint(params, options) {
    return useNewsDataQuery(methodName, params, options);
  };
}

/**
 * Underlying hook that all endpoint hooks delegate to. Exposed in case you
 * want to call an endpoint by name dynamically.
 *
 * @param {string} methodName
 * @param {object|null} [params]  null is the same as no params. `paginate`
 *   is not supported and sets a `NewsdataValidationError`; on the news and
 *   count endpoints, `scroll: true` merges the pages.
 * @param {{ enabled?: boolean }} [options]
 */
export function useNewsDataQuery(methodName, params, options) {
  const client = useNewsDataClient();
  const enabled = options?.enabled ?? true;

  // Serialize params so React's dep array compares by value, not reference.
  // Inline `{ q: 'x' }` would otherwise re-fetch on every render.
  const paramsKey = stableKey(params);

  // Keep params in a ref so refetch() always uses the latest values without
  // re-creating the callback when params change (it's already keyed by
  // paramsKey via useCallback's deps).
  const paramsRef = useRef(params);
  paramsRef.current = params;

  const [state, setState] = useState({
    data: null,
    error: null,
    isLoading: enabled,
  });

  // Every request (mount, param change, refetch) takes the next id; only the
  // newest may set state, so a slow older response can never overwrite the
  // result of a newer one.
  const requestIdRef = useRef(0);

  const run = useCallback((requestId) => {
    const isLatest = () => requestId === requestIdRef.current;
    let promise;
    try {
      if (typeof client[methodName] !== 'function') {
        throw new Error(`Client has no method ${methodName}`);
      }
      // paginate makes the client return an async generator, which a hook
      // would hold as data without ever sending a request.
      if (paramsRef.current?.paginate) {
        throw new NewsdataValidationError(
          'the query hooks do not support paginate; page with useNewsDataClient()',
          'paginate',
        );
      }
      // null params mean no params, like an absent argument.
      promise = Promise.resolve(client[methodName](paramsRef.current ?? undefined));
    } catch (error) {
      // A client that throws synchronously must not leave isLoading stuck.
      if (isLatest()) setState({ data: null, error, isLoading: false });
      return Promise.reject(error);
    }
    setState((s) => ({ ...s, isLoading: true, error: null }));
    promise.then(
      (data) => { if (isLatest()) setState({ data, error: null, isLoading: false }); },
      (error) => { if (isLatest()) setState({ data: null, error, isLoading: false }); },
    );
    return promise;
  }, [client, methodName]);

  // paramsKey isn't in deps because run reads params via ref; refetch is
  // stable across re-renders unless the client or methodName changes.
  const refetch = useCallback(() => {
    requestIdRef.current += 1;
    return run(requestIdRef.current);
  }, [run]);

  useEffect(() => {
    if (!enabled) {
      setState({ data: null, error: null, isLoading: false });
      return undefined;
    }

    requestIdRef.current += 1;
    const requestId = requestIdRef.current;
    setState((s) => ({ ...s, isLoading: true, error: null }));

    // Deferred so that a run whose cleanup has already happened — StrictMode's
    // discarded first mount, or params that changed again — sends nothing.
    Promise.resolve().then(() => {
      if (requestId !== requestIdRef.current) return;
      // run() records the outcome in state; this copy of the promise is unused.
      run(requestId).catch(() => {});
    });

    return () => {
      // Whatever this run started is stale from here on.
      requestIdRef.current += 1;
    };
    // paramsKey makes the effect re-run on param changes; the ref keeps the
    // actual object available without including it in deps.
  }, [run, paramsKey, enabled]);

  return { ...state, refetch };
}

/** Hook for /1/latest — latest news. */
export const useLatestNews = createNewsDataHook('latestApi');
/** Hook for /1/archive — historical news. */
export const useArchiveNews = createNewsDataHook('archiveApi');
/** Hook for /1/crypto — cryptocurrency news. */
export const useCryptoNews = createNewsDataHook('cryptoApi');
/** Hook for /1/sources — available news sources. */
export const useNewsSources = createNewsDataHook('sourcesApi');
/** Hook for /1/market — market / financial news. */
export const useMarketNews = createNewsDataHook('marketApi');
/**
 * Hook for /1/count — news counts: one total, or one count per time interval
 * when `interval` is set (requires from_date, to_date).
 */
export const useNewsCount = createNewsDataHook('countApi');
/**
 * Hook for /1/crypto/count — crypto counts: one total, or one count per time
 * interval when `interval` is set (requires dates).
 */
export const useCryptoCount = createNewsDataHook('cryptoCountApi');
/**
 * Hook for /1/market/count — market counts: one total, or one count per time
 * interval when `interval` is set (requires dates).
 */
export const useMarketCount = createNewsDataHook('marketCountApi');

// ---- v2 ------------------------------------------------------------------
//
// v2 takes the snake_case filter vocabulary (`q_in_title`, `exclude_country`,
// `source_url`, `source_priority`, `content`, `remove_duplicate`, …) and
// answers with `total_results` / `next_page`.

/** Hook for /2/news — latest news, or historical with from_date / to_date. */
export const useNews = createNewsDataHook('news');
/** Hook for /2/market — market / financial news. */
export const useMarket = createNewsDataHook('market');
/** Hook for /2/crypto — cryptocurrency news. */
export const useCrypto = createNewsDataHook('crypto');
/** Hook for /2/sources — available news sources. */
export const useSources = createNewsDataHook('sources');
/**
 * Hook for /2/count/news — news counts per time interval; the overall count
 * is in `total_results`.
 */
export const useCountNews = createNewsDataHook('countNews');
/**
 * Hook for /2/count/market — market counts per time interval; the overall
 * count is in `total_results`.
 */
export const useCountMarket = createNewsDataHook('countMarket');
/**
 * Hook for /2/count/crypto — crypto counts per time interval; the overall
 * count is in `total_results`.
 */
export const useCountCrypto = createNewsDataHook('countCrypto');

function stableKey(value) {
  if (value == null) return '';
  // Sort keys so {a:1,b:2} and {b:2,a:1} produce the same string.
  try {
    return JSON.stringify(value, Object.keys(value).sort());
  } catch {
    return String(value);
  }
}
