'use strict';
/**
 * Minimal MyInstants scraper API for LD Chat.
 * No dependencies; Node 20 (global fetch).
 *
 * GET /trending?q=tr&page=1
 * GET /best?q=tr&page=1
 * GET /search?q=<term>&page=1
 */
const http = require('http');

const PORT = Number(process.env.PORT || 3100);
const CACHE_TTL_MS = 60 * 60 * 1000;
const BASE = 'https://www.myinstants.com';
const cache = new Map();

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function cacheSet(key, value) {
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 300) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) cache.delete(oldest[0]);
  }
}

function buildUrl(kind, q, page) {
  const p = Math.max(1, Math.min(50, Number(page) || 1));
  if (kind === 'search') {
    return `${BASE}/search/?name=${encodeURIComponent(q)}&page=${p}`;
  }
  if (kind === 'best') {
    return `${BASE}/index/tr/?sort=best&page=${p}`;
  }
  return `${BASE}/index/tr/?page=${p}`;
}

function decodeEntities(value) {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function parsePage(html, page) {
  const items = [];
  const seen = new Set();
  const chunks = html.split('<div class="instant">');
  for (const chunk of chunks) {
    const play = chunk.match(/onclick="play\('([^']+)'\s*,\s*'[^']*'\s*,\s*'([^']+)'\)/);
    const name = chunk.match(/instant-link[^>]*>([^<]+)</);
    if (!play || !name) continue;
    const slug = play[2].trim();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    let path = play[1].trim();
    if (!path.startsWith('/')) path = '/' + path;
    items.push({
      id: slug,
      name: decodeEntities(name[1].trim()),
      slug,
      url: `${BASE}${path}`,
      page,
    });
    if (items.length >= 42) break;
  }
  return items;
}

async function fetchPage(kind, q, page) {
  const target = buildUrl(kind, q, page);
  const key = `${kind}:${kind === 'search' ? q : 'tr'}:${page}`;
  const cached = cacheGet(key);
  if (cached) return { ...cached, cached: true };
  const res = await fetch(target, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) LD-Chat-Soundboard/1.0',
      'Accept-Language': 'tr-TR,tr;q=0.9,en;q=0.8',
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  const html = await res.text();
  const value = { page, query: kind === 'search' ? q : 'tr', items: parsePage(html, page) };
  cacheSet(key, value);
  return { ...value, cached: false };
}

function send(res, status, body) {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': status === 200 ? 'public, max-age=300' : 'no-store',
    'Content-Length': Buffer.byteLength(json),
  });
  res.end(json);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
      });
      return res.end();
    }
    if (req.method !== 'GET') return send(res, 405, { error: 'method_not_allowed' });

    const path = url.pathname.replace(/^\/+/, '');
    const kind = path.split('/')[0];
    if (!['trending', 'best', 'search'].includes(kind)) {
      return send(res, 404, { error: 'not_found' });
    }
    const q = (url.searchParams.get('q') || (kind === 'search' ? '' : 'tr')).trim();
    if (kind === 'search' && !q) return send(res, 400, { error: 'q_required' });
    const page = Number(url.searchParams.get('page') || 1);
    const result = await fetchPage(kind, q, page);
    return send(res, 200, { ok: true, ...result });
  } catch (error) {
    return send(res, 502, {
      ok: false,
      error: 'upstream_failed',
      detail: String(error && error.message ? error.message : error).slice(0, 160),
    });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`myinstants-api listening on 127.0.0.1:${PORT}`);
});
