// Real-time news with useNewsStream. Registers a demo query once, streams it,
// and lists the matching articles as they arrive.
//
// The demo query is a news query (q="pizza"). Render <App type="market" /> for
// a financial-market query instead (market_id aapl-us-vy and msft-us-vy, which
// needs market access on your plan); market articles also carry the tickers
// they mention.
//
// Registrations persist on the account and are not removed on unmount. Delete
// the demo query when you are done with
// useNewsDataClient().websocketDelete(registrationId).

import React, { useEffect, useState } from 'react';
import { NewsDataProvider, NewsdataApiError, useNewsDataClient, useNewsStream } from 'newsdataapi';

const DEMO_MARKET_IDS = ['aapl-us-vy', 'msft-us-vy']; // Apple and Microsoft listings

function LiveStream({ type }) {
  const client = useNewsDataClient();
  const [registrationId, setRegistrationId] = useState(null);
  const [status, setStatus] = useState('registering…');
  const [registerError, setRegisterError] = useState(null);

  useEffect(() => {
    let cancelled = false;
    const market = type === 'market';
    const query = market ? `market_id=${DEMO_MARKET_IDS.join(',')}` : 'q="pizza"';
    const register = market
      ? client.websocketRegisterMarket({ market_id: DEMO_MARKET_IDS })
      : client.websocketRegisterNews({ q: 'pizza' });

    register
      .then(({ results }) => {
        // The query now exists on the account, so report it even if this
        // component has gone away in the meantime.
        const message = `registered demo query ${query} -> ${results.registration_id}`;
        console.log(message);
        if (cancelled) return;
        setStatus(message);
        setRegistrationId(results.registration_id);
      })
      .catch((err) => {
        // Registering an identical query again answers 409 with the existing
        // id in the response body: reuse it instead of failing.
        const existingId = err instanceof NewsdataApiError && err.statusCode === 409
          ? err.responseBody?.results?.registration_id
          : null;
        if (existingId) {
          const message = `query already registered; reusing ${existingId}`;
          console.log(message);
          if (cancelled) return;
          setStatus(message);
          setRegistrationId(existingId);
        } else if (!cancelled) {
          setRegisterError(err);
        }
      });

    return () => { cancelled = true; };
  }, [client, type]);

  // A falsy id defers connecting until registration resolves; unmounting
  // closes the connection.
  const { articles, error, isConnected } = useNewsStream(registrationId);

  if (registerError) return <p style={{ color: 'crimson' }}>Could not register: {registerError.message}</p>;

  return (
    <div>
      <p>{status}</p>
      {error
        ? <p style={{ color: 'crimson' }}>Stream error: {error.message}</p>
        : <p>{isConnected ? 'live' : 'connecting…'}</p>}
      <ul>
        {articles.map((a) => {
          // market articles also list the tickers they mention
          const tickers = Array.isArray(a.ticker) && a.ticker.length > 0 ? `[${a.ticker.join(', ')}] ` : '';
          return <li key={a.id}>{`${tickers}${a.title} - ${a.url}`}</li>;
        })}
      </ul>
    </div>
  );
}

const apiKey = import.meta.env.VITE_NEWSDATA_API_KEY;

export default function App({ type = 'news' }) {
  // NewsDataProvider throws while rendering when the key is missing.
  if (!apiKey) {
    return <p>Set VITE_NEWSDATA_API_KEY in .env.local to load the news.</p>;
  }
  return (
    <NewsDataProvider apiKey={apiKey}>
      <h1>Live {type === 'market' ? 'market news' : 'news'}</h1>
      <LiveStream type={type} />
    </NewsDataProvider>
  );
}
