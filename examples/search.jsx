// User-driven search with debounced input. Shows the `enabled` flag and
// `refetch` returned by the hook.

import React, { useEffect, useState } from 'react';
import { NewsDataProvider, useNews } from 'newsdataapi';

function SearchBox() {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');

  useEffect(() => {
    const id = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(id);
  }, [query]);

  const { data, error, isLoading, refetch } = useNews(
    { q: debounced, language: 'en' },
    { enabled: debounced.length > 0 },
  );

  return (
    <div>
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search news…"
      />
      <button onClick={() => refetch()} disabled={!debounced}>Refresh</button>

      {!debounced && <p>Type something to search.</p>}
      {isLoading && <p>Searching…</p>}
      {error && <p style={{ color: 'crimson' }}>{error.message}</p>}

      <ul>
        {data?.results?.map((a) => (
          <li key={a.id}>{a.title}</li>
        ))}
      </ul>
    </div>
  );
}

const apiKey = import.meta.env.VITE_NEWSDATA_API_KEY;

export default function App() {
  // NewsDataProvider throws while rendering when the key is missing.
  if (!apiKey) {
    return <p>Set VITE_NEWSDATA_API_KEY in .env.local to load the news.</p>;
  }
  return (
    <NewsDataProvider apiKey={apiKey}>
      <SearchBox />
    </NewsDataProvider>
  );
}
