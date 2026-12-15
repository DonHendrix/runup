// The Runup NOTAM relay: lets the Runup desktop app (Runup for Windows) read this
// Worker's NOTAM copy. Read-only, with no sign-in. It only answers:
//   GET /relay/notams?ids=KMSY,KTYR&route=lat,lon,lat,lon&width=10&nav=ID:lat:lon,...
//   GET /relay/notams/status
//
// Open to everyone when RELAY_OPEN = "yes" in wrangler.toml. Otherwise a request must
// carry the private relay key (secret RELAY_KEY) in the X-Runup-Relay-Key header.
// Each computer (IP address) may ask RELAY_LIMIT times a minute, and identical
// questions are answered from Cloudflare's cache for 60 seconds.
import { fetchNotams, MAX_NAVAIDS, MAX_PATH, type NotamEnv } from './notams';
import { notamStatus } from './notamSync';
import type { RouteLine } from '../src/lib/apiTypes';

export interface RelayEnv extends NotamEnv {
  /** "yes" = anyone may use the relay. Anything else = only with RELAY_KEY. */
  RELAY_OPEN?: string;
  /** Secret: the private key that opens the relay while RELAY_OPEN isn't "yes". */
  RELAY_KEY?: string;
  /** Cloudflare rate limiting binding ([[ratelimits]] in wrangler.toml). */
  RELAY_LIMIT?: { limit(o: { key: string }): Promise<{ success: boolean }> };
}

const ICAO = /^[A-Z0-9]{3,4}$/;
const CACHE_SECONDS = 60;

const reply = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': status === 200 ? `public, max-age=${CACHE_SECONDS}` : 'no-store', ...extra },
  });

function routeFrom(q: URLSearchParams): RouteLine | null {
  const n = (q.get('route') ?? '').split(',').map(Number);
  if (n.length < 4 || n.length % 2 || n.length > 2 * MAX_PATH || n.some((v) => !Number.isFinite(v))) return null;
  const pts = Array.from({ length: n.length / 2 }, (_, k) => ({ lat: n[2 * k], lon: n[2 * k + 1] }));
  const navaids = (q.get('nav') ?? '').split(',').filter(Boolean).slice(0, MAX_NAVAIDS).map((x) => {
    const [id, lat, lon] = x.split(':');
    return { id: (id ?? '').toUpperCase(), lat: Number(lat), lon: Number(lon) };
  });
  return { from: pts[0], to: pts[pts.length - 1], widthNm: Number(q.get('width') ?? 10), ...(pts.length > 2 ? { path: pts } : {}), ...(q.has('nav') ? { navaids } : {}) };
}

/** Constant-time compare, so the key can't be guessed a letter at a time. */
function same(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

type CacheLike = { match(r: Request): Promise<Response | undefined>; put(r: Request, res: Response): Promise<void> };
const edgeCache = (): CacheLike | null => ((globalThis as { caches?: { default?: CacheLike } }).caches?.default ?? null);

export async function relay(request: Request, env: RelayEnv, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'X-Runup-Relay-Key', 'Access-Control-Allow-Methods': 'GET' } });
  }
  if (request.method !== 'GET') return reply({ error: 'Only GET' }, 405);
  const open = env.RELAY_OPEN === 'yes';
  if (!open && !same(request.headers.get('X-Runup-Relay-Key') ?? '', env.RELAY_KEY ?? '')) {
    return reply({ error: 'The Runup NOTAM relay isn’t open to the public yet.' }, 403);
  }
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (env.RELAY_LIMIT && !(await env.RELAY_LIMIT.limit({ key: ip })).success) {
    return reply({ error: 'Too many requests. Try again in a minute.' }, 429, { 'Retry-After': '60' });
  }

  const url = new URL(request.url);
  // The same question from anyone gets the same answer for a minute (the key isn't part of it).
  const cacheKey = new Request(`${url.origin}${url.pathname}?${[...url.searchParams].sort().map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`);
  const cache = edgeCache();
  const hit = await cache?.match(cacheKey).catch(() => undefined);
  if (hit) return hit;

  let res: Response;
  if (url.pathname === '/relay/notams/status') {
    const s = await notamStatus(env) as Record<string, unknown>;
    res = reply({ connected: s.connected, environment: s.environment, downloaded: s.downloaded, notamsInCopy: s.notamsInCopy, upToDateAsOf: s.upToDateAsOf, minutesOld: s.minutesOld, stale: s.stale });
  } else if (url.pathname === '/relay/notams') {
    const ids = String(url.searchParams.get('ids') ?? '').toUpperCase().split(',').map((s) => s.trim()).filter((s) => ICAO.test(s)).slice(0, 10);
    res = reply(await fetchNotams(env, ids, Date.now(), routeFrom(url.searchParams)));
  } else {
    return reply({ error: 'Not found' }, 404);
  }
  if (cache && res.status === 200) {
    const copy = res.clone();
    const put = cache.put(cacheKey, copy).catch(() => undefined);
    if (ctx) ctx.waitUntil(put); else await put;
  }
  return res;
}
