// A minimal app: wrap the tree in <NewsDataProvider> and use a hook inside.
// Written for Vite, which supplies VITE_NEWSDATA_API_KEY from .env.local; in
// Next.js read process.env.NEXT_PUBLIC_NEWSDATA_API_KEY instead.

import React from 'react';
import { NewsDataProvider, useNews } from 'newsdataapi';

function LatestHeadlines() {
  const { data, error, isLoading } = useNews({
    q: 'bitcoin',
    country: ['us', 'gb'],
    language: 'en',
  });

  if (isLoading) return <p>Loading…</p>;
  if (error) return <p style={{ color: 'crimson' }}>Error: {error.message}</p>;

  return (
    <ul>
      {data?.results?.map((article) => (
        <li key={article.id}>
          <a href={article.url} target="_blank" rel="noreferrer">
            {article.title}
          </a>
        </li>
      ))}
    </ul>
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
      <h1>Latest news</h1>
      <LatestHeadlines />
    </NewsDataProvider>
  );
}
