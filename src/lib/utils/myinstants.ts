/** MyInstants proxy API (ttmadethat.shop) — cached on our VPS. */
export interface MyInstantsSound {
  id: string;
  name: string;
  url: string;
  slug?: string;
}

const BASE = 'https://ttmadethat.shop/api/myinstants';

async function get(path: string, params: Record<string, string>): Promise<MyInstantsSound[]> {
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(`${BASE}${path}?${qs}`);
  if (!res.ok) throw new Error(`MyInstants ${res.status}`);
  const json = (await res.json()) as { items?: MyInstantsSound[] };
  return Array.isArray(json.items)
    ? json.items.filter((i) => i && typeof i.id === 'string' && typeof i.url === 'string')
    : [];
}

export function fetchTrending(page = 1): Promise<MyInstantsSound[]> {
  return get('/trending', { q: 'tr', page: String(page) });
}

export function fetchBest(page = 1): Promise<MyInstantsSound[]> {
  return get('/best', { q: 'tr', page: String(page) });
}

export function searchSounds(query: string, page = 1): Promise<MyInstantsSound[]> {
  return get('/search', { q: query, page: String(page) });
}
