// NOTAMs for a briefing, read from Runup's own copy of the FAA's NOTAMs.
//
// Briefings never ask the FAA directly. A timer (notamSync.ts) keeps the copy in
// the database up to date: one big download a day, then small "what changed"
// updates every few minutes. So the FAA sees the same few requests whether one
// person or fifty are using the app.
//
// This file also holds the FAA sign-in, which notamSync.ts uses.
//
// NMS_ENV in wrangler.toml picks the FAA environment:
//   "test"        the FAA's test (staging) environment: sample data, not for flight
//   "production"  real NOTAMs (only after the FAA moves you to production)
import type { NavaidNotam, Notam, NotamResult, RouteLine, RouteNavaid, RouteNotam } from '../src/lib/apiTypes';
import { offsetNm, pathBox, type LatLon } from '../src/lib/geo';
import { modelVariation } from '../src/lib/magvar';
import { withPlace, type MirrorRow } from './aixm';
import { checkPath } from '../src/lib/shapes';
import { isNavaidNotam, isRouteKind, isTfrNotam, shapeFromGeoJson, shapeFromText, type NavRef, type Shape } from './notamShapes';
import type { D1Like } from './db';

export { checkPath };

export interface NotamEnv {
  FAA_NMS_CLIENT_ID?: string;
  FAA_NMS_CLIENT_SECRET?: string;
  NMS_ENV?: string;
  DB?: D1Like;
}

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export const HOSTS = {
  test: 'https://api-staging.cgifederal-aim.com',
  production: 'https://api-nms.aim.faa.gov',
} as const;
export type NmsEnv = keyof typeof HOSTS;
export const whichEnv = (env: NotamEnv): NmsEnv => (env.NMS_ENV === 'production' ? 'production' : 'test');

const TOKEN_REUSE_MS = 25 * 60_000;
/** After this long without an update, the NOTAMs get a warning (and stay out of the AI summary). */
export const STALE_MS = 60 * 60_000;

export const NOT_CONNECTED: NotamResult = { status: 'not_connected', message: 'NOTAMs not yet connected', notams: [] };

export class NmsError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

// ---- The bearer token, kept between requests while the Worker stays warm ----

let token: { key: string; value: string; until: number } | null = null;
let tokenRequest: Promise<string> | null = null;

// The FAA production gateway refuses more than one request per second ("spike arrest"),
// so requests to it are spaced out. The test environment has no such limit.
export const FAA_SPACING_MS = 1100;
let spacing = FAA_SPACING_MS;
let lastFaaRequest = 0;
/** For tests: change the spacing (0 = none). */
export function setFaaSpacing(ms: number) {
  spacing = ms;
}
async function spaceOut(env: NotamEnv) {
  if (whichEnv(env) !== 'production' || !spacing) return;
  const wait = lastFaaRequest + spacing - Date.now();
  if (wait > 0) await new Promise((done) => setTimeout(done, wait));
  lastFaaRequest = Date.now();
}

/** Shortens a request path for messages (FAA file links can be very long). */
const shortPath = (path: string) => {
  const p = path.split('?')[0].replace(/^\/nmsapi/, '');
  return p.length > 40 ? `${p.slice(0, 39)}…` : p;
};

/** For tests: forget the token. */
export function resetNmsToken() {
  token = null;
  tokenRequest = null;
  lastFaaRequest = 0;
}

/** What the FAA said in an error answer, briefly (never contains our keys). */
async function faaSaid(r: Response): Promise<string> {
  const t = (await r.text().catch(() => '')).trim();
  let said = t;
  try {
    const j = JSON.parse(t) as Record<string, unknown>;
    const fault = j.fault as { faultstring?: unknown } | undefined; // the FAA gateway's own errors
    said = String(j.message ?? j.ErrorCode ?? j.error_description ?? j.error ?? fault?.faultstring ?? '');
  } catch { /* plain text */ }
  return said.trim() ? ` (${said.trim().slice(0, 120)})` : '';
}

// The sign-in is also kept in the database, so every timer run and briefing shares
// one sign-in for 25 minutes instead of signing in again each time.
// Stored by FAA address only, so the client ID never goes into the database.
async function sharedToken(env: NotamEnv, host: string, now: number): Promise<string | null> {
  const row = await env.DB?.prepare('SELECT value, until FROM nms_token WHERE key = ?').bind(host).first<{ value: string; until: number }>().catch(() => null);
  return row && now < row.until ? row.value : null;
}

async function forgetToken(env: NotamEnv, host: string) {
  token = null;
  await env.DB?.prepare('DELETE FROM nms_token WHERE key = ?').bind(host).run().catch(() => {});
}

async function getToken(env: NotamEnv, host: string, fetcher: Fetcher, now: number): Promise<string> {
  const key = `${host}|${env.FAA_NMS_CLIENT_ID}`;
  if (token && token.key === key && now < token.until) return token.value;
  tokenRequest ??= (async () => {
    const shared = await sharedToken(env, host, now);
    if (shared) {
      token = { key, value: shared, until: now + 60_000 }; // check the database again in a minute
      return shared;
    }
    await spaceOut(env);
    const r = await fetcher(`${host}/v1/auth/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${btoa(`${env.FAA_NMS_CLIENT_ID}:${env.FAA_NMS_CLIENT_SECRET}`)}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    }).catch(() => null);
    if (!r) throw new NmsError('couldn’t reach the FAA sign-in');
    if (r.status === 400 || r.status === 401) throw new NmsError('the FAA didn’t accept the client ID or secret');
    if (!r.ok) throw new NmsError(`the FAA sign-in answered ${r.status}${await faaSaid(r)}`, r.status);
    const body = (await r.json()) as { access_token?: string; expires_in?: string | number };
    if (!body.access_token) throw new NmsError('the FAA sign-in sent no token');
    const life = Math.min(Number(body.expires_in) * 1000 || TOKEN_REUSE_MS, TOKEN_REUSE_MS);
    token = { key, value: body.access_token, until: now + life };
    await env.DB?.prepare('INSERT OR REPLACE INTO nms_token (key, value, until) VALUES (?, ?, ?)').bind(host, body.access_token, now + life).run().catch(() => {});
    return body.access_token;
  })().finally(() => { tokenRequest = null; });
  return tokenRequest;
}

/** GET from the FAA NOTAM service (path starts with /nmsapi), signed in. Signs in again once if the token is refused. */
export async function faaGet(env: NotamEnv, path: string, fetcher: Fetcher, now: number, headers: Record<string, string> = {}, retried = false): Promise<Response> {
  const host = HOSTS[whichEnv(env)];
  const bearer = await getToken(env, host, fetcher, now);
  await spaceOut(env);
  const r = await fetcher(`${host}${path}`, { headers: { Authorization: `Bearer ${bearer}`, ...headers } }).catch(() => null);
  if (!r) throw new NmsError('couldn’t reach the FAA NOTAM service');
  if (r.status === 401 && !retried) {
    await forgetToken(env, host); // expired early; sign in again once
    return faaGet(env, path, fetcher, now, headers, true);
  }
  if (r.status === 429) {
    // Which request, when the FAA says to try again, and its reason, so it can be passed on to the FAA.
    const what = shortPath(path);
    const wait = r.headers.get('Retry-After');
    throw new NmsError(`the FAA says too many requests for ${what}${wait ? `, try again after ${wait}` : ''}${await faaSaid(r)}`, 429);
  }
  if (!r.ok) {
    // Say which request failed and what the FAA said, so problems can be fixed from the status page.
    const what = shortPath(path);
    throw new NmsError(`the FAA NOTAM service answered ${r.status} for ${what}${await faaSaid(r)}`, r.status);
  }
  return r;
}

// ---- Turning the FAA's GeoJSON (used by the updates) into rows ----

interface NmsFeature {
  geometry?: unknown;
  properties?: {
    coreNOTAMData?: {
      notam?: {
        id?: string; number?: string; text?: string; type?: string; location?: string; icaoLocation?: string;
        effectiveStart?: string; effectiveEnd?: string; estimated?: string | boolean; schedule?: string; cancelationDate?: string;
        coordinates?: string; radius?: string;
      };
      notamTranslation?: { type?: string; simpleText?: string; formattedText?: string }[];
    };
  };
}

export function parseNotams(features: unknown, now = Date.now()): MirrorRow[] {
  if (!Array.isArray(features)) return [];
  return (features as NmsFeature[]).flatMap((f) => {
    const core = f.properties?.coreNOTAMData;
    const n = core?.notam;
    if (!n?.id) return [];
    // The "local format" is the familiar raw text, e.g. "!BOI 10/108 BOI RWY 10L/28R CLSD ...".
    const local = core?.notamTranslation?.find((t) => t.type === 'LOCAL_FORMAT')?.simpleText;
    const text = (local || [n.number, n.text].filter(Boolean).join(' ')).trim();
    const endMs = n.effectiveEnd ? Date.parse(n.effectiveEnd) : NaN;
    const endsAt = Number.isNaN(endMs) || new Date(endMs).getUTCFullYear() >= 9000 ? null : endMs;
    const cancelledAt = n.cancelationDate ? Date.parse(n.cancelationDate) : NaN;
    return [{
      id: n.id,
      location: n.location ?? null,
      icaoLocation: n.icaoLocation ?? null,
      endsAt,
      // The updates include NOTAMs that were cancelled or have ended: those come out of the copy.
      cancelled: n.type === 'C' || cancelledAt <= now || (endsAt !== null && endsAt <= now) || !text,
      ...withPlace(text, isRouteKind(text)
        ? shapeFromGeoJson(f.geometry) ?? shapeFromText(text) ?? (n.coordinates ? shapeFromText(`${n.radius ?? 0}NM RADIUS OF ${n.coordinates}`) : null)
        : null),
      notam: {
        id: n.id,
        icao: n.icaoLocation || n.location || '',
        text,
        number: n.number,
        start: n.effectiveStart,
        end: n.effectiveEnd,
        estimated: n.estimated === true || n.estimated === 'true',
        schedule: n.schedule || undefined,
      },
    }];
  });
}

// ---- Reading the copy for a briefing ----

export interface SyncState {
  env: string;
  gen: number; // which copy briefings read; 0 = nothing downloaded yet
  fresh_at: number | null; // the copy is up to date as of this time
  full_at: number | null;
  full_tried_at: number | null;
  delta_from: string | null;
  delta_at: number | null;
  busy_until: number | null;
  count: number | null;
  last_error: string | null;
  last_error_at: number | null;
  note: string | null;
  format?: number;
}

export async function readState(db: D1Like, which: NmsEnv): Promise<SyncState | null> {
  return db.prepare('SELECT * FROM notam_sync WHERE env = ?').bind(which).first<SyncState>();
}

/** The names an airport may be filed under: KHOU is also "HOU"; PHNL is "HNL". */
function names(icao: string): string[] {
  return /^[KP][A-Z0-9]{3}$/.test(icao) ? [icao, icao.slice(1)] : [icao];
}

const minutes = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 90 ? `${m} min` : `${Math.round(m / 60)} hours`;
};

/** The route's points: the waypoint path, or the straight line. */
export const routePath = (route: RouteLine): LatLon[] => (route.path && route.path.length >= 2 ? route.path : [route.from, route.to]);

/** At most this many navaids per briefing. */
export const MAX_NAVAIDS = 40;

/** The navaids the app sent: real ids and positions only, each id once. */
export function cleanNavaids(list: unknown): RouteNavaid[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: RouteNavaid[] = [];
  for (const n of list as RouteNavaid[]) {
    const id = typeof n?.id === 'string' ? n.id.toUpperCase() : '';
    if (!/^[A-Z0-9]{1,5}$/.test(id) || seen.has(id) || !okPoint(n)) continue;
    seen.add(id);
    out.push({ id, lat: n.lat, lon: n.lon });
    if (out.length >= MAX_NAVAIDS) break;
  }
  return out;
}

/** Where a NOTAM given from a navaid is: a circle around the point it describes. */
export function placeFromNavaid(ref: NavRef, nav: RouteNavaid): Shape {
  let at: LatLon = { lat: nav.lat, lon: nav.lon };
  if (ref.brg !== null && ref.dist > 0) {
    // A VOR radial is magnetic; turn it into true with the variation there.
    const brg = ref.mag ? ref.brg + modelVariation(nav.lat, nav.lon) : ref.brg;
    at = offsetNm(at, brg, ref.dist);
  }
  return { c: [at.lat, at.lon], r: ref.r };
}

/** NOTAMs about the navaids themselves (filed under the navaid's id, with the NAV keyword). */
async function navaidNotams(db: D1Like, which: NmsEnv, gen: number, navs: RouteNavaid[], now: number): Promise<NavaidNotam[]> {
  if (!navs.length) return [];
  const ids = navs.map((n) => n.id);
  const rows = await db.prepare(
    `SELECT location, data FROM notams WHERE env = ? AND gen = ? AND location IN (${ids.map(() => '?').join(',')}) AND (ends_at IS NULL OR ends_at > ?)`,
  ).bind(which, gen, ...ids, now).all<{ location: string; data: string }>();
  const out: NavaidNotam[] = [];
  for (const r of rows.results) {
    const n = JSON.parse(r.data) as Notam;
    if (isNavaidNotam(n.text)) out.push({ ...n, navaid: r.location });
  }
  return out.sort((a, b) => ids.indexOf(a.navaid) - ids.indexOf(b.navaid));
}

/** Airspace NOTAMs within route.widthNm of the route (every leg), nearest the departure first. */
async function alongRoute(db: D1Like, which: NmsEnv, gen: number, route: RouteLine, now: number, skip: Set<string>, navs: RouteNavaid[] = []): Promise<RouteNotam[]> {
  const width = Math.min(Math.max(route.widthNm, 0), 100);
  const path = routePath(route);
  const box = pathBox(path, width);
  const rows = await db.prepare(
    `SELECT data, shape FROM notams WHERE env = ? AND gen = ? AND shape IS NOT NULL
       AND max_lat >= ? AND min_lat <= ? AND max_lon >= ? AND min_lon <= ? AND (ends_at IS NULL OR ends_at > ?)`,
  ).bind(which, gen, box.minLat, box.maxLat, box.minLon, box.maxLon, now).all<{ data: string; shape: string }>();
  const out: RouteNotam[] = [];
  for (const r of rows.results) {
    const n = JSON.parse(r.data) as Notam;
    if (skip.has(n.id)) continue;
    const hit = checkPath(JSON.parse(r.shape), path, width);
    if (hit) out.push({ ...n, ...hit, ...(isTfrNotam(n.text) ? { shape: JSON.parse(r.shape) as Shape } : {}) });
  }
  // The ones that only say where they are from a navaid: placed now we know where it is.
  if (navs.length) {
    const ids = navs.map((n) => n.id);
    const placed = await db.prepare(
      `SELECT data, nav_ref FROM notams WHERE env = ? AND gen = ? AND navaid IN (${ids.map(() => '?').join(',')}) AND (ends_at IS NULL OR ends_at > ?)`,
    ).bind(which, gen, ...ids, now).all<{ data: string; nav_ref: string }>();
    for (const r of placed.results) {
      const n = JSON.parse(r.data) as Notam;
      const ref = JSON.parse(r.nav_ref) as NavRef;
      const nav = navs.find((x) => x.id === ref.id);
      if (!nav || skip.has(n.id) || out.some((x) => x.id === n.id)) continue;
      const hit = checkPath(placeFromNavaid(ref, nav), path, width);
      if (hit) out.push({ ...n, ...hit, placedFrom: ref.id });
    }
  }
  return out.sort((a, b) => a.alongNm - b.alongNm || a.offRouteNm - b.offRouteNm).slice(0, 300);
}

/** At most this many points on a route (departure, waypoints, destination). */
export const MAX_PATH = 14;

const okPoint = (p: { lat?: unknown; lon?: unknown } | null | undefined) =>
  !!p && typeof p.lat === 'number' && typeof p.lon === 'number' && Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;

const validRoute = (r: RouteLine | null | undefined): r is RouteLine =>
  !!r && okPoint(r.from) && okPoint(r.to) && typeof r.widthNm === 'number' && Number.isFinite(r.widthNm) &&
  (r.path === undefined || (Array.isArray(r.path) && r.path.length >= 2 && r.path.length <= MAX_PATH && r.path.every(okPoint)));

export async function fetchNotams(env: NotamEnv, airports: string[], now = Date.now(), route?: RouteLine | null): Promise<NotamResult> {
  if (!env.FAA_NMS_CLIENT_ID || !env.FAA_NMS_CLIENT_SECRET) return NOT_CONNECTED;
  if (!env.DB) return { status: 'error', message: 'NOTAMs unavailable (no database)', notams: [] };
  const which = whichEnv(env);
  const state = await readState(env.DB, which).catch(() => null);
  if (!state?.gen || !state.fresh_at) {
    const why = state?.last_error ? ` The last try said: ${state.last_error}.` : '';
    return { status: 'error', message: `NOTAMs not downloaded from the FAA yet. The first download starts within a few minutes of setting up.${why}`, notams: [] };
  }

  const wanted = [...new Set(airports)];
  const byName = new Map(wanted.flatMap((icao) => names(icao).map((n) => [n, icao] as const)));
  const keys = [...byName.keys()];
  const notams: Notam[] = [];
  if (keys.length) {
    const marks = keys.map(() => '?').join(',');
    const rows = await env.DB.prepare(
      `SELECT location, icao_location, data FROM notams WHERE env = ? AND gen = ? AND (icao_location IN (${marks}) OR location IN (${marks})) AND (ends_at IS NULL OR ends_at > ?)`,
    ).bind(which, state.gen, ...keys, ...keys, now).all<{ location: string | null; icao_location: string | null; data: string }>();
    for (const r of rows.results) {
      const icao = byName.get(r.icao_location ?? '') ?? byName.get(r.location ?? '');
      if (icao) notams.push({ ...(JSON.parse(r.data) as Notam), icao });
    }
  }
  // Same order as the airports were asked for.
  notams.sort((a, b) => wanted.indexOf(a.icao) - wanted.indexOf(b.icao));
  const navs = validRoute(route) ? cleanNavaids(route.navaids) : [];
  const along = validRoute(route)
    ? { widthNm: Math.min(Math.max(route.widthNm, 0), 100), legs: routePath(route).length - 1, notams: await alongRoute(env.DB, which, state.gen, route, now, new Set(notams.map((n) => n.id)), navs) }
    : undefined;
  const navaids = validRoute(route) && route.navaids ? { ids: navs.map((n) => n.id), notams: await navaidNotams(env.DB, which, state.gen, navs, now) } : undefined;

  const asOf = new Date(state.fresh_at).toISOString();
  const age = now - state.fresh_at;
  if (which === 'test') return { status: 'test', message: 'FAA test environment, not for flight. These are sample NOTAMs, not real ones.', notams, asOf, route: along, navaids };
  if (age > STALE_MS) {
    return { status: 'stale', message: `These NOTAMs were last updated ${minutes(age)} ago; updates from the FAA have stopped. Check NOTAMs another way before flight.`, notams, asOf, route: along, navaids };
  }
  return { status: 'ok', message: `${notams.length} NOTAM${notams.length === 1 ? '' : 's'} from the FAA`, notams, asOf, route: along, navaids };
}
