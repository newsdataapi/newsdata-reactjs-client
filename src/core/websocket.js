// Real-time WebSocket support for NewsData.io.
//
// Uses the browser's global `WebSocket`. No dependency is required; pass
// `options.WebSocket` to supply your own implementation when running somewhere
// it is missing (Node < 22, jsdom without a WebSocket, tests).

import {
  WS_BASE_URL,
  WS_POLICY_VIOLATION,
  WS_RECONNECT_DELAY,
  WS_RECONNECT_DELAY_MAX,
  WS_OPEN_TIMEOUT,
} from './constants.js';
import {
  NewsdataError,
  NewsdataValidationError,
  NewsdataWebSocketError,
  NewsdataWebSocketAuthError,
} from './errors.js';
import { redactApiKey, warnWebsocketRegisterDeprecated } from './client.js';

/**
 * NewsData.io real-time WebSocket service.
 *
 * Registers, lists, and deletes the account's real-time queries and streams
 * the responses for a registered query:
 *
 * ```js
 * const client = new NewsDataApiClient(apiKey);
 * const ws = new NewsDataApiWebSocket(client);
 *
 * const { results } = await ws.websocketRegisterNews({ q: 'bitcoin' });
 *
 * for await (const response of ws.stream(results.registration_id)) {
 *   for (const article of response.results) console.log(article.title);
 * }
 * ```
 *
 * Transient drops are reconnected automatically with a capped exponential
 * backoff; pass `reconnect: false` to stop on the first disconnect. A
 * permanent rejection throws `NewsdataWebSocketAuthError` and is never
 * retried. The error response the server sends with a refusal is never
 * yielded: it becomes the thrown error's message, `code` and `responseBody`.
 *
 * Break out of the loop (or call `close()`) to stop; the connection is closed
 * either way, and `close()` also cuts short a pending reconnect wait.
 */
export class NewsDataApiWebSocket {
  #client;

  #baseUrl;

  #reconnect;

  #reconnectDelay;

  #reconnectDelayMax;

  #openTimeout;

  #WebSocketImpl;

  #onOpen;

  #onClose;

  #socket = null;

  #closed = false;

  /** Ends the pending reconnect wait early; set while one is running. */
  #wake = null;

  /**
   * @param {import('./client.js').NewsDataApiClient} client
   *   Supplies the API key and performs the management HTTP calls. Not closed
   *   by this class.
   * @param {object} [options]
   * @param {string} [options.baseUrl]           WebSocket endpoint.
   * @param {boolean} [options.reconnect]        Auto-reconnect; default true.
   * @param {number} [options.reconnectDelay]    ms before the first reconnect.
   * @param {number} [options.reconnectDelayMax] Cap on the reconnect delay.
   * @param {number} [options.openTimeout]       ms to wait for the handshake.
   * @param {Function} [options.WebSocket]       WebSocket implementation.
   * @param {() => void} [options.onOpen]        Called each time a connection
   *   opens (the handshake succeeded).
   * @param {(info: {code: number|null, reason: string}) => void} [options.onClose]
   *   Called each time a connection closes or fails, before any reconnect wait.
   *   Errors thrown by either callback are logged and otherwise ignored.
   */
  constructor(client, options = {}) {
    if (!client) {
      throw new NewsdataValidationError('client is required', 'client');
    }
    for (const name of ['onOpen', 'onClose']) {
      if (options[name] != null && typeof options[name] !== 'function') {
        throw new NewsdataValidationError(`${name} must be a function`, name);
      }
    }
    this.#client = client;
    this.#baseUrl = options.baseUrl ?? WS_BASE_URL;
    this.#reconnect = options.reconnect ?? true;
    this.#reconnectDelay = options.reconnectDelay ?? WS_RECONNECT_DELAY;
    this.#reconnectDelayMax = options.reconnectDelayMax ?? WS_RECONNECT_DELAY_MAX;
    this.#openTimeout = options.openTimeout ?? WS_OPEN_TIMEOUT;
    this.#WebSocketImpl = options.WebSocket ?? globalThis.WebSocket;
    this.#onOpen = options.onOpen ?? null;
    this.#onClose = options.onClose ?? null;

    if (typeof this.#WebSocketImpl !== 'function') {
      throw new NewsdataError(
        'No WebSocket implementation available; browsers provide one globally, '
        + 'or pass options.WebSocket.',
      );
    }
  }

  // ---- query management -------------------------------------------------

  /**
   * Register a real-time news query.
   * See NewsDataApiClient#websocketRegisterNews.
   */
  websocketRegisterNews(params = {}) {
    return this.#client.websocketRegisterNews(params);
  }

  /**
   * Register a real-time financial-market query; needs market access on the
   * plan. See NewsDataApiClient#websocketRegisterMarket.
   */
  websocketRegisterMarket(params = {}) {
    return this.#client.websocketRegisterMarket(params);
  }

  /**
   * Register a real-time news query, after reporting its deprecation once per
   * page (or process). Takes exactly the parameters of websocketRegisterNews.
   * @deprecated Use websocketRegisterNews() instead, or
   *   websocketRegisterMarket() for market news. websocketRegister will be
   *   removed in a future release.
   */
  async websocketRegister(params = {}) {
    warnWebsocketRegisterDeprecated();
    return this.#client.websocketRegisterNews(params);
  }

  /** List registered queries. See NewsDataApiClient#websocketFetch. */
  websocketFetch() {
    return this.#client.websocketFetch();
  }

  /** Delete a registered query. See NewsDataApiClient#websocketDelete. */
  websocketDelete(registrationId) {
    return this.#client.websocketDelete(registrationId);
  }

  // ---- streaming --------------------------------------------------------

  #url(registrationId) {
    const search = new URLSearchParams({
      apikey: this.#client.apiKeyForWebSocket,
      registration_id: registrationId,
    });
    return `${this.#baseUrl}?${search.toString()}`;
  }

  #nextDelay(delay) {
    return Math.min(delay * 2, this.#reconnectDelayMax);
  }

  /**
   * Connect and yield each response for `registrationId` as it arrives.
   * Responses have `status`, `total_results` and `results` keys, and their
   * articles carry the same v2 layout as `news()` results — or as `market()`
   * results for a market registration (with `market_id` and `ticker`, no
   * `category` or `ai.region`).
   *
   * @param {string} registrationId
   * @returns {AsyncGenerator<object>}
   */
  async* stream(registrationId) {
    if (typeof registrationId !== 'string' || registrationId === '') {
      throw new NewsdataValidationError(
        'registrationId must be a non-empty string',
        'registration_id',
      );
    }
    const url = this.#url(registrationId);
    const logUrl = redactApiKey(url);
    let delay = this.#reconnectDelay;
    this.#closed = false;

    try {
      while (!this.#closed) {
        // The error response the server sends right before it closes a
        // refused connection. Never yielded: raised with that close instead.
        let errorResponse = null;
        let refusedDelay = delay;
        const session = this.#connect(url, logUrl, () => {
          // reset after a successful connect, unless the server refuses it
          refusedDelay = delay;
          delay = this.#reconnectDelay;
        });

        try {
          for await (const message of session) {
            let response;
            try {
              response = JSON.parse(message);
            } catch {
              continue; // skip malformed frames
            }
            if (!response || typeof response !== 'object' || Array.isArray(response)) {
              continue;
            }
            if (response.status === 'error') {
              // sent right before the server closes the connection: raise it
              // with that close, and keep backing off
              errorResponse = response;
              delay = refusedDelay;
              continue;
            }
            yield response;
          }
        } catch (err) {
          if (this.#closed) return;
          const permanent = this.#permanentAuthError(err, errorResponse);
          if (permanent) throw permanent;
          if (!this.#reconnect) throw toTransientError(err, errorResponse);
          this.#client.logForWebSocket(
            'warn',
            `connection to ${logUrl} failed (${err.message}); reconnecting in ${delay}ms`,
          );
        }

        if (this.#closed) return;
        // A clean close with reconnect disabled ends the stream.
        if (!this.#reconnect) return;
        await this.#wait(delay);
        delay = this.#nextDelay(delay);
      }
    } finally {
      this.close();
    }
  }

  /** Sleep `ms` before a reconnect; `close()` ends the wait at once. */
  #wait(ms) {
    return new Promise((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        if (this.#wake === wake) this.#wake = null;
        resolve();
      };
      const timer = setTimeout(wake, ms);
      this.#wake = wake;
    });
  }

  /** Run a user callback; a throw is logged rather than breaking the stream. */
  #notify(callback, ...args) {
    if (!callback) return;
    try {
      callback(...args);
    } catch (err) {
      this.#client.logForWebSocket('warn', `stream callback threw: ${err?.message ?? err}`);
    }
  }

  /**
   * Bridge one WebSocket connection's events into an async iterable of raw
   * message payloads. Throws a `WsClosed` when the socket drops. `onOpen`
   * runs when the handshake completes.
   */
  #connect(url, logUrl, onOpen) {
    const socket = new this.#WebSocketImpl(url);
    this.#socket = socket;

    /** @type {string[]} */
    const queue = [];
    /** @type {{resolve: Function, reject: Function}[]} */
    const waiters = [];
    let failure = null;
    let done = false;

    const settle = () => {
      while (waiters.length) {
        const waiter = waiters.shift();
        if (queue.length) waiter.resolve({ value: queue.shift(), done: false });
        else if (failure) waiter.reject(failure);
        else if (done) waiter.resolve({ value: undefined, done: true });
        else {
          waiters.unshift(waiter);
          return;
        }
      }
    };

    let openTimer = null;
    if (this.#openTimeout > 0) {
      openTimer = setTimeout(() => {
        failure = new WsClosed('handshake timed out', null, false);
        try { socket.close(); } catch { /* already closing */ }
        settle();
      }, this.#openTimeout);
    }

    socket.addEventListener('open', () => {
      if (openTimer) clearTimeout(openTimer);
      this.#client.logForWebSocket('info', `connected to ${logUrl}`);
      onOpen();
      this.#notify(this.#onOpen);
    });

    socket.addEventListener('message', (event) => {
      const { data } = event;
      queue.push(typeof data === 'string' ? data : String(data));
      settle();
    });

    socket.addEventListener('error', () => {
      // The close event that follows carries the code; record nothing here so
      // the close handler classifies the failure.
    });

    socket.addEventListener('close', (event) => {
      if (openTimer) clearTimeout(openTimer);
      const code = event?.code ?? null;
      const reason = event?.reason || '';
      if (code === 1000) {
        done = true; // normal closure
      } else {
        failure = new WsClosed(reason || `connection closed (${code})`, code, true, reason);
      }
      this.#notify(this.#onClose, { code, reason });
      settle();
    });

    return {
      [Symbol.asyncIterator]() {
        return {
          next() {
            if (queue.length) {
              return Promise.resolve({ value: queue.shift(), done: false });
            }
            if (failure) return Promise.reject(failure);
            if (done) return Promise.resolve({ value: undefined, done: true });
            return new Promise((resolve, reject) => {
              waiters.push({ resolve, reject });
            });
          },
          return() {
            try { socket.close(); } catch { /* already closing */ }
            return Promise.resolve({ value: undefined, done: true });
          },
        };
      },
    };
  }

  /**
   * Decide whether a failure is a permanent rejection.
   *
   * On a refusal the server accepts the handshake, sends one error response
   * ({"status":"error","results":{"message":...,"code":...}}) and closes.
   * Close 1008 is permanent: bad apikey, unknown registration_id, or no market
   * access for a market registration (Unauthorized, InvalidRequest), exhausted
   * credits (ApiLimitExceeded,
   * ApiKeyLimitExceeded), or too many devices on one registration_id
   * (DeviceLimitExceeded); the close reason is that bare code. Every other
   * close code — 1011 (server error), 1013 (the client read too slowly) — is
   * transient and reconnects.
   *
   * @param {Error} err
   * @param {object|null} errorResponse The error response received before the close.
   * @returns {NewsdataWebSocketAuthError|null}
   */
  #permanentAuthError(err, errorResponse) {
    if (err instanceof WsClosed && err.code === WS_POLICY_VIOLATION) {
      return new NewsdataWebSocketAuthError(
        frameMessage(errorResponse) ?? (err.reason || 'connection rejected'),
        err,
        { responseBody: errorResponse, code: frameCode(errorResponse) ?? (err.reason || null) },
      );
    }
    return null;
  }

  /**
   * Close the active connection, ending any in-flight `stream()` — at once,
   * even while it waits to reconnect.
   */
  close() {
    this.#closed = true;
    if (this.#wake) this.#wake();
    if (this.#socket) {
      try { this.#socket.close(); } catch { /* already closing */ }
      this.#socket = null;
    }
  }
}

/** Internal marker for a dropped connection, carrying the close code and reason. */
class WsClosed extends Error {
  constructor(message, code, wasOpen, reason = '') {
    super(message);
    this.name = 'WsClosed';
    this.code = code;
    this.wasOpen = wasOpen;
    this.reason = reason;
  }
}

/** The human-readable message in a server error response, if any. */
function frameMessage(errorResponse) {
  const results = errorResponse?.results;
  if (typeof results === 'string' && results !== '') return results;
  const message = results && typeof results === 'object' ? results.message : undefined;
  return typeof message === 'string' && message !== '' ? message : null;
}

/** The error code in a server error response (e.g. "Unauthorized"), if any. */
function frameCode(errorResponse) {
  const results = errorResponse?.results;
  const code = results && typeof results === 'object' ? results.code : undefined;
  return typeof code === 'string' && code !== '' ? code : null;
}

/**
 * Wrap a transient failure, used only when reconnect is disabled. An error
 * response received before the close supplies the message.
 */
function toTransientError(err, errorResponse = null) {
  if (errorResponse !== null) {
    return new NewsdataWebSocketError(
      frameMessage(errorResponse) ?? 'connection closed',
      err,
      { responseBody: errorResponse, code: frameCode(errorResponse) },
    );
  }
  if (err instanceof WsClosed) {
    return new NewsdataWebSocketError(err.code === null ? err.message : 'connection closed', err);
  }
  return new NewsdataWebSocketError(`connection error: ${err.message}`, err);
}
