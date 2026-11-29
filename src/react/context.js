// React context that holds a single NewsDataApiClient instance for the tree.
//
// Written in plain JS (no JSX) so the package needs no build step. Consumers
// import the Provider and render it at the top of their app:
//
//   import { NewsDataProvider } from 'newsdataapi';
//   <NewsDataProvider apiKey={process.env.REACT_APP_NEWSDATA_API_KEY}>
//     <App />
//   </NewsDataProvider>

import {
  createContext, createElement, useContext, useMemo, useRef,
} from 'react';
import { NewsDataApiClient } from '../core/client.js';

const NewsDataContext = createContext(null);

/**
 * Provider that constructs (or accepts) a NewsDataApiClient and shares it via
 * React context. Pass `apiKey` (and optional `options`) to construct one, or
 * pass an existing `client` to take full control of the lifecycle.
 *
 * The client is rebuilt only when `apiKey` or an option's value changes —
 * plain values compare by value, functions and objects (`fetch`, `logger`)
 * by identity — so an inline `options={{ ... }}` is safe. A rebuilt client
 * refetches every hook and reopens every stream.
 *
 * @param {object} props
 * @param {string} [props.apiKey]
 * @param {object} [props.options]   Forwarded to `new NewsDataApiClient(apiKey, options)`.
 * @param {NewsDataApiClient} [props.client]  Use this instance instead of constructing one.
 * @param {React.ReactNode} props.children
 */
export function NewsDataProvider({ apiKey, options, client, children }) {
  const stableOptions = useShallowStable(options);
  const value = useMemo(() => {
    if (client) return client;
    return new NewsDataApiClient(apiKey, stableOptions);
    // Recreate only when the inputs that define identity change.
  }, [client, apiKey, stableOptions]);

  return createElement(NewsDataContext.Provider, { value }, children);
}

/**
 * Return the previous `value` while it is shallowly equal to the new one, so
 * a fresh-but-equal object keeps its identity for memo dependencies.
 */
function useShallowStable(value) {
  const ref = useRef(value);
  if (!shallowEqual(ref.current, value)) ref.current = value;
  return ref.current;
}

function shallowEqual(a, b) {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (key) => Object.prototype.hasOwnProperty.call(b, key) && Object.is(a[key], b[key]),
  );
}

/**
 * Access the NewsDataApiClient provided by the nearest <NewsDataProvider>.
 *
 * Throws if called outside a provider — that's almost always a setup bug, and
 * silently returning `null` makes it harder to diagnose.
 *
 * @returns {NewsDataApiClient}
 */
export function useNewsDataClient() {
  const client = useContext(NewsDataContext);
  if (!client) {
    throw new Error(
      'useNewsDataClient must be used inside <NewsDataProvider>. '
      + 'Wrap your tree with <NewsDataProvider apiKey="..."> or pass `client=`.',
    );
  }
  return client;
}
