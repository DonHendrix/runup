// Runup's copy of the FAA's TFRs (temporary flight restrictions), from tfr.faa.gov.
//
// The desktop app runs syncTfrs when it opens and every so often. Each run:
//   1. gets the list of every current TFR (one small request),
//   2. reads the detail file of each TFR that's new, or that it last read over 6 hours
//      ago: its exact shape, floor and ceiling, and start and end times,
//   3. drops the TFRs that are no longer on the list.
// Briefings read the copy (routeTfrs), so they never wait on tfr.faa.gov.
//
// If tfr.faa.gov can't be reached (or hasn't been for 3 hours), briefings use the TFR
// NOTAMs in the NOTAM copy instead, and say so.
import type { NotamResult, RouteLine, RouteNotam, Tfr, TfrArea, TfrResult } from '../src/lib/apiTypes';
import { pathBox } from '../src/lib/geo';
import { checkPath, shapeBox, type Shape } from '../src/lib/shapes';
import type { D1Like } from './db';
import { isTfrNotam } from './notamShapes';
import { routePath } from './notams';

export { isTfrNotam };

export interface TfrEnv { DB?: D1Like }
export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const LIST_URL = 'https://tfr.faa.gov/tfrapi/exportTfrList';
const detailUrl = (id: string) => `https://tfr.faa.gov/download/detail_${id.replace('/', '_')}.xml`;
const HOUR = 3_600_000;
const REREAD_MS = 6 * HOUR; // read each TFR's detail again this often (they can be changed)
const MIN_GAP_MS = 10 * 60_000; // never ask tfr.faa.gov more often than this, whatever the timer says
export const TFR_STALE_MS = 3 * HOUR; // older than this: use the TFR NOTAMs instead
const MAX_DETAILS = 120; // detail files per run (there are usually 50–100 TFRs)
const AT_ONCE = 5;
const HEADERS = { 'User-Agent': 'runup-briefing-app', Accept: '*/*' };

interface ListItem { notam_id?: string; type?: string; facility?: string; state?: string; description?: string }

// ---------- Reading a detail file ----------

const tag = (xml: string, name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml)?.[1]?.trim();
const tags = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([^<]*)</${name}>`, 'g'))].map((m) => m[1].trim());
const blocks = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}[\\s>][\\s\\S]*?</${name}>`, 'g'))].map((m) => m[0]);

/** "38.96472222N" / "077.75583333W" → signed degrees. */
function degrees(s: string | undefined): number | null {
  const m = /^([\d.]+)\s*([NSEW])$/.exec((s ?? '').toUpperCase());
  if (!m) return null;
  const v = +m[1] * (m[2] === 'S' || m[2] === 'W' ? -1 : 1);
  return Number.isFinite(v) ? v : null;
}

/** "2026-10-24T15:00:00" → ISO (the times are UTC; the zone label next to them isn't always right). */
function isoTime(s: string | undefined): string | undefined {
  if (!s) return undefined;
  const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

function points(xml: string): [number, number][] {
  const out: [number, number][] = [];
  for (const avx of blocks(xml, 'Avx')) {
    const lat = degrees(tag(avx, 'geoLat'));
    const lon = degrees(tag(avx, 'geoLong'));
    if (lat !== null && lon !== null) out.push([lat, lon]);
  }
  return out;
}

const TO_NM: Record<string, number> = { NM: 1, KM: 0.539957, M: 0.000539957, FT: 1 / 6076.12, MI: 0.868976, SM: 0.868976 };

function areaShape(group: string): Shape | null {
  // The merged area is the outline the FAA draws (circles already turned into points).
  const merged = /<abdMergedArea[\s>][\s\S]*?<\/abdMergedArea>/.exec(group)?.[0];
  const pts = merged ? points(merged) : [];
  if (pts.length >= 3) return { p: pts.slice(0, 200) };
  // Otherwise the shape itself: a circle, or a list of points.
  const shapes = /<aseShapes[\s>][\s\S]*?<\/aseShapes>/.exec(group)?.[0] ?? group;
  for (const avx of blocks(shapes, 'Avx')) {
    if (tag(avx, 'codeType') !== 'CIR') continue;
    const lat = degrees(tag(avx, 'geoLatArc') ?? tag(avx, 'geoLat'));
    const lon = degrees(tag(avx, 'geoLongArc') ?? tag(avx, 'geoLong'));
    const r = Number(tag(avx, 'valRadiusArc')) * (TO_NM[(tag(avx, 'uomRadiusArc') ?? 'NM').toUpperCase()] ?? 1);
    if (lat !== null && lon !== null && Number.isFinite(r)) return { c: [lat, lon], r };
  }
  const all = points(shapes);
  return all.length >= 3 ? { p: all.slice(0, 200) } : null;
}

/** Floor or ceiling: value, unit (FT or FL) and code (HEI = above ground, ALT = above sea level, STD = flight level). */
function level(area: string, which: 'Lower' | 'Upper'): { ft: number | null; ref: 'AGL' | 'MSL' } {
  const v = Number(tag(area, `valDistVer${which}`));
  const uom = (tag(area, `uomDistVer${which}`) ?? 'FT').toUpperCase();
  const code = (tag(area, `codeDistVer${which}`) ?? 'ALT').toUpperCase();
  if (!Number.isFinite(v) || tag(area, `valDistVer${which}`) === undefined) return { ft: null, ref: 'MSL' };
  return { ft: uom === 'FL' || code === 'STD' && v < 1000 ? v * 100 : v, ref: code === 'HEI' ? 'AGL' : 'MSL' };
}

/** One TFR from its detail file (and its line in the list). */
export function parseTfrXml(xml: string, item: ListItem): Tfr {
  const areas: TfrArea[] = [];
  for (const group of blocks(xml, 'TFRAreaGroup')) {
    const shape = areaShape(group);
    if (!shape) continue;
    const area = /<aseTFRArea[\s>][\s\S]*?<\/aseTFRArea>/.exec(group)?.[0] ?? group;
    const floor = level(area, 'Lower');
    const ceiling = level(area, 'Upper');
    const start = isoTime(tag(group, 'dateEffective'));
    const end = isoTime(tag(group, 'dateExpire'));
    areas.push({
      shape, floorFt: floor.ft ?? 0, floorRef: floor.ft === null ? 'AGL' : floor.ref, ceilingFt: ceiling.ft, ceilingRef: ceiling.ref,
      ...(start ? { start } : {}), ...(end ? { end } : {}),
    });
  }
  const starts = tags(xml, 'dateEffective').map(isoTime).filter((x): x is string => !!x).sort();
  const ends = tags(xml, 'dateExpire').map(isoTime).filter((x): x is string => !!x).sort();
  const purpose = tag(xml, 'txtDescrPurpose');
  return {
    id: item.notam_id ?? '',
    type: (item.type ?? '').toUpperCase(),
    description: item.description ?? '',
    ...(purpose ? { purpose } : {}),
    ...(starts[0] ? { start: starts[0] } : {}),
    ...(ends.length ? { end: ends[ends.length - 1] } : {}),
    areas,
  };
}

// ---------- Keeping the copy up to date ----------

interface SyncRow { last_try: number | null; last_ok: number | null; last_error: string | null; count: number | null }

const readSync = (db: D1Like) => db.prepare('SELECT last_try, last_ok, last_error, count FROM tfr_sync WHERE id = 1').first<SyncRow>();

async function writeSync(db: D1Like, fields: Partial<SyncRow>) {
  await db.prepare('INSERT OR IGNORE INTO tfr_sync (id) VALUES (1)').run();
  const keys = Object.keys(fields) as (keyof SyncRow)[];
  await db.prepare(`UPDATE tfr_sync SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = 1`).bind(...keys.map((k) => fields[k] ?? null)).run();
}

function rowFor(db: D1Like, t: Tfr, now: number) {
  const boxes = t.areas.map((a) => shapeBox(a.shape));
  const box = boxes.length
    ? [Math.min(...boxes.map((b) => b.minLat)), Math.max(...boxes.map((b) => b.maxLat)), Math.min(...boxes.map((b) => b.minLon)), Math.max(...boxes.map((b) => b.maxLon))]
    : [null, null, null, null];
  const ends = t.end ? Date.parse(t.end) : null;
  return db.prepare('INSERT OR REPLACE INTO tfrs (id, data, min_lat, max_lat, min_lon, max_lon, ends_at, fetched_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(t.id, JSON.stringify(t), ...box, ends, now);
}

/** One run of the timer. Returns what it did, for the log. */
export async function syncTfrs(env: TfrEnv, fetcher: Fetcher = (u, i) => fetch(u, i), now = Date.now()): Promise<string> {
  const db = env.DB;
  if (!db) return 'skipped (no database)';
  const state = await readSync(db).catch(() => undefined);
  if (state === undefined) return 'skipped (run npm run db:remote to add the TFR table)';
  if (state?.last_try && now - state.last_try < MIN_GAP_MS) return 'skipped (checked recently)';
  await writeSync(db, { last_try: now });
  try {
    const res = await fetcher(LIST_URL, { headers: HEADERS });
    if (!res.ok) throw new Error(`tfr.faa.gov list answered ${res.status}`);
    const list = (await res.json()) as ListItem[];
    if (!Array.isArray(list)) throw new Error('tfr.faa.gov list wasn’t a list');
    const items = list.filter((x) => typeof x?.notam_id === 'string' && /^\d\/\d{1,5}$/.test(x.notam_id));
    const have = new Map((await db.prepare('SELECT id, fetched_at FROM tfrs').all<{ id: string; fetched_at: number }>()).results.map((r) => [r.id, r.fetched_at]));
    const need = items.filter((x) => !have.has(x.notam_id!) || now - have.get(x.notam_id!)! > REREAD_MS).slice(0, MAX_DETAILS);

    let read = 0, failed = 0;
    const stmts = [];
    for (let i = 0; i < need.length; i += AT_ONCE) {
      const got = await Promise.all(need.slice(i, i + AT_ONCE).map(async (item) => {
        try {
          const r = await fetcher(detailUrl(item.notam_id!), { headers: HEADERS });
          if (!r.ok) throw new Error(String(r.status));
          return parseTfrXml(await r.text(), item);
        } catch {
          return null;
        }
      }));
      for (const t of got) {
        if (t) { stmts.push(rowFor(db, t, now)); read++; } else failed++;
      }
    }
    // TFRs that are no longer on the FAA's list are over (or cancelled).
    const current = new Set(items.map((x) => x.notam_id!));
    for (const id of have.keys()) if (!current.has(id)) stmts.push(db.prepare('DELETE FROM tfrs WHERE id = ?').bind(id));
    if (stmts.length) await db.batch(stmts);
    if (failed && failed === need.length && need.length > 3) throw new Error(`couldn’t read any of ${failed} TFR detail files`);
    await writeSync(db, { last_ok: now, last_error: failed ? `${failed} TFR detail file${failed === 1 ? '' : 's'} couldn’t be read` : null, count: items.length });
    return `TFRs: ${items.length} on the list, ${read} read${failed ? `, ${failed} failed` : ''}`;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await writeSync(db, { last_error: msg.slice(0, 300) });
    return `TFRs failed: ${msg}`;
  }
}

/** For /api/tfrs/status. */
export async function tfrStatus(env: TfrEnv) {
  const s = env.DB ? await readSync(env.DB).catch(() => null) : null;
  return {
    lastTry: s?.last_try ? new Date(s.last_try).toISOString() : null,
    lastOk: s?.last_ok ? new Date(s.last_ok).toISOString() : null,
    lastError: s?.last_error ?? null,
    count: s?.count ?? null,
  };
}

// ---------- Briefings ----------

/** "SFC-3000FT AGL", "FROM THE SURFACE UP TO AND INCLUDING 17999FT MSL", "SFC-FL180": floor and ceiling from a NOTAM's text. */
export function altitudesFromText(text: string): Pick<TfrArea, 'floorFt' | 'floorRef' | 'ceilingFt' | 'ceilingRef'> {
  const t = text.toUpperCase();
  const one = (s: string): { ft: number | null; ref: 'AGL' | 'MSL' } => {
    if (/^(SFC|SURFACE|GND)/.test(s)) return { ft: 0, ref: 'AGL' };
    if (/^UNL/.test(s)) return { ft: null, ref: 'MSL' };
    const fl = /^FL\s?(\d{2,3})/.exec(s);
    if (fl) return { ft: +fl[1] * 100, ref: 'MSL' };
    const ft = /^(\d+)\s*FT\s*(AGL|MSL)?/.exec(s);
    return ft ? { ft: +ft[1], ref: ft[2] === 'AGL' ? 'AGL' : 'MSL' } : { ft: null, ref: 'MSL' };
  };
  const LEVEL = '(?:THE\\s+)?(SFC|SURFACE|GND|FL\\s?\\d{2,3}|\\d+\\s*FT(?:\\s*(?:AGL|MSL))?|UNL\\w*)';
  const m = new RegExp(`${LEVEL}\\s*(?:-|UP TO AND INCLUDING|UP TO BUT NOT INCLUDING|TO)\\s*${LEVEL}`).exec(t);
  if (!m) return { floorFt: 0, floorRef: 'AGL', ceilingFt: null, ceilingRef: 'MSL' };
  const lo = one(m[1]), hi = one(m[2]);
  return { floorFt: lo.ft ?? 0, floorRef: lo.ft === null ? 'AGL' : lo.ref, ceilingFt: hi.ft, ceilingRef: hi.ref };
}

/** TFRs from the NOTAM copy's route check (each comes with its shape). */
export function tfrsFromNotams(route: RouteNotam[] | undefined): TfrResult['tfrs'] {
  return (route ?? []).filter((n) => n.shape && isTfrNotam(n.text)).map((n) => ({
    id: n.number ?? n.id,
    type: /91\.141|\bVIP\b/i.test(n.text) ? 'VIP' : /99\.7|SECURITY/i.test(n.text) ? 'SECURITY' : /91\.137|FIRE/i.test(n.text) ? 'HAZARDS' : /SPACE/i.test(n.text) ? 'SPACE OPERATIONS' : 'TFR',
    description: '',
    ...(n.start ? { start: n.start } : {}),
    ...(n.end && !n.estimated ? { end: n.end } : {}),
    areas: [{ shape: n.shape!, ...altitudesFromText(n.text) }],
    text: n.text,
    offRouteNm: n.offRouteNm, alongNm: n.alongNm, direction: n.direction,
  }));
}

/**
 * TFRs within route.widthNm of the route, nearest the departure first.
 * `notams` is asked for only when the TFR copy can't be used.
 */
export async function routeTfrs(env: TfrEnv, route: RouteLine, now: number, notams: () => Promise<NotamResult>): Promise<TfrResult> {
  const width = Number.isFinite(route.widthNm) ? Math.min(Math.max(route.widthNm, 0), 100) : 10;
  const state = env.DB ? await readSync(env.DB).catch(() => null) : null;
  if (env.DB && state?.last_ok && now - state.last_ok < TFR_STALE_MS) {
    const path = routePath(route);
    const box = pathBox(path, width);
    const rows = await env.DB.prepare(
      `SELECT data FROM tfrs WHERE max_lat >= ? AND min_lat <= ? AND max_lon >= ? AND min_lon <= ? AND (ends_at IS NULL OR ends_at > ?)`,
    ).bind(box.minLat, box.maxLat, box.minLon, box.maxLon, now).all<{ data: string }>();
    const tfrs: TfrResult['tfrs'] = [];
    for (const r of rows.results) {
      const t = JSON.parse(r.data) as Tfr;
      let best: ReturnType<typeof checkPath> = null;
      for (const a of t.areas) {
        const hit = checkPath(a.shape, path, width);
        if (hit && (!best || hit.offRouteNm < best.offRouteNm)) best = hit;
      }
      if (best) tfrs.push({ ...t, ...best });
    }
    tfrs.sort((a, b) => a.alongNm - b.alongNm || a.offRouteNm - b.offRouteNm);
    return { status: 'ok', message: `${state.count ?? '?'} TFRs nationwide from tfr.faa.gov`, asOf: new Date(state.last_ok).toISOString(), widthNm: width, tfrs };
  }
  // The FAA's TFR site isn't available: the TFR NOTAMs in the NOTAM copy.
  const n = await notams().catch(() => null);
  const why = state?.last_error ? ` (it said: ${state.last_error})` : '';
  if (!n || n.status === 'error' || n.status === 'not_connected' || !n.route) {
    return { status: 'error', message: `TFRs unavailable: tfr.faa.gov hasn’t answered${why}, and there are no NOTAMs to use instead. Check TFRs at tfr.faa.gov or with Flight Service.`, widthNm: width, tfrs: [] };
  }
  return {
    status: 'notams',
    message: `tfr.faa.gov hasn’t answered lately${why}, so these come from the TFR NOTAMs. Their shapes and altitudes are read from the NOTAM text, so check TFRs at tfr.faa.gov too.`,
    asOf: n.asOf, widthNm: width, tfrs: tfrsFromNotams(n.route.notams),
  };
}
