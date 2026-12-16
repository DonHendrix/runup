// Waypoints between the departure and destination ("Via" on the briefing form).
//
// You type them in order, e.g. "CWK ACT". Navaids come from the list Runup carries
// (src/data/navaids.json, from OurAirports: aviationweather.gov's navaid lookup comes back
// empty), fixes from the Worker's own FAA list (/api/fixes), airports from aviationweather.gov:
//   - 5 letters (BLUBL)              a named fix / intersection
//   - 2 or 3 letters (ACT, CWK)      a VOR or NDB; if there's none by that name, an airport (KACT)
//   - 4 characters, or with a digit  an airport (KTPL, T82)
//   - 3045N09712W (or 304512N0971230W) a lat/long point, as ForeFlight writes user waypoints
// Several places can share a name (an NDB in one state, a VOR in another), so the
// one closest to the point before it is used.
//
// Lookups are kept in this browser: waypoints don't move.
import { alongPathNm, courseTrue, distanceNm, routeBox, type LatLon } from './geo';
import { readJson, writeJson } from './storage';

export type WaypointKind = 'airport' | 'navaid' | 'fix' | 'point';

export interface Waypoint {
  id: string;
  kind: WaypointKind;
  /** For a navaid: VOR, VORTAC, VOR/DME, NDB... */
  type?: string;
  name?: string;
  pos: LatLon;
}

/** At most this many waypoints. */
export const MAX_VIA = 40;

// ---------- Lat/long points ----------

/** 3045N09712W, or with seconds 304512N0971230W. */
const POINT = /^(\d{2})(\d{2})(\d{2})?([NS])(\d{3})(\d{2})(\d{2})?([EW])$/;

export const isPointId = (id: string) => POINT.test(id);

/** "3045N09712W" → 30.75, -97.2 (null if it isn't a valid point). */
export function pointPos(id: string): LatLon | null {
  const m = POINT.exec(id);
  if (!m) return null;
  const [, la, lam, las, ns, lo, lom, los, ew] = m;
  if (+lam >= 60 || +lom >= 60 || (las && +las >= 60) || (los && +los >= 60)) return null;
  const lat = (+la + +lam / 60 + (las ? +las / 3600 : 0)) * (ns === 'S' ? -1 : 1);
  const lon = (+lo + +lom / 60 + (los ? +los / 3600 : 0)) * (ew === 'W' ? -1 : 1);
  return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null;
}

/** 30.75, -97.2 → "3045N09712W" (to the nearest minute, or second when it isn't a whole minute). */
export function pointId({ lat, lon }: LatLon): string {
  const parts = (v: number) => {
    const s = Math.round(Math.abs(v) * 3600);
    return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  };
  const [a, b, c] = parts(lat), [d, e, f] = parts(lon);
  const p2 = (n: number, w = 2) => String(n).padStart(w, '0');
  const secs = c !== 0 || f !== 0;
  return `${p2(a)}${p2(b)}${secs ? p2(c) : ''}${lat < 0 ? 'S' : 'N'}${p2(d, 3)}${p2(e)}${secs ? p2(f) : ''}${lon < 0 ? 'W' : 'E'}`;
}

/** "3045N09712W" → "30°45'N 97°12'W" */
function pointName(id: string): string {
  const m = POINT.exec(id)!;
  const [, la, lam, las, ns, lo, lom, los, ew] = m;
  return `${+la}°${lam}'${las ? `${las}"` : ''}${ns} ${+lo}°${lom}'${los ? `${los}"` : ''}${ew}`;
}

const pointWaypoint = (id: string): Waypoint[] => {
  const pos = pointPos(id);
  return pos ? [{ id, kind: 'point', name: pointName(id), pos }] : [];
};

/** "cwk, act dct blubl 3045N/09712W" → ["CWK", "ACT", "BLUBL", "3045N09712W"] ("DCT" = direct, left out). */
export function splitVia(text: string): string[] {
  return text.toUpperCase()
    .replace(/(\d{4,6}[NS])\s*\/\s*(\d{5,7}[EW])/g, '$1$2') // 3045N/09712W → 3045N09712W
    .split(/[\s,;/>-]+/)
    .filter((t) => t && t !== 'DCT' && (/^[A-Z0-9]{2,5}$/.test(t) || isPointId(t)))
    .slice(0, MAX_VIA);
}

/** What kinds of place a typed id can be, most likely first. */
export function kindsFor(id: string): WaypointKind[] {
  if (isPointId(id)) return ['point'];
  if (/^[A-Z]{5}$/.test(id)) return ['fix'];
  if (/^[A-Z]{2,3}$/.test(id)) return ['navaid', 'airport'];
  if (/^[A-Z0-9]{3,4}$/.test(id)) return ['airport'];
  return [];
}

// ---------- Reading the answers ----------

interface PlaceJson {
  id?: string; icaoId?: string; faaId?: string; type?: string; name?: string; site?: string;
  lat?: number | string; lon?: number | string; latitude?: number | string; longitude?: number | string;
}

const toPos = (x: PlaceJson): LatLon | null => {
  const lat = Number(x.lat ?? x.latitude);
  const lon = Number(x.lon ?? x.longitude);
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && (lat !== 0 || lon !== 0) ? { lat, lon } : null;
};

const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/\b(Vor|Vortac|Ndb|Dme|Tacan)\b/gi, (w) => w.toUpperCase());

/** Navaid answers → waypoints, by the id you typed. */
export function readNavaids(list: PlaceJson[]): Waypoint[] {
  const out: Waypoint[] = [];
  for (const x of list) {
    const pos = toPos(x);
    const id = String(x.id ?? '').toUpperCase();
    if (!pos || !id) continue;
    const type = x.type ? String(x.type).toUpperCase() : undefined;
    out.push({ id, kind: 'navaid', type, name: x.name ? `${titleCase(String(x.name))}${type ? ` ${type}` : ''}` : type, pos });
  }
  return out;
}

export function readFixes(list: PlaceJson[]): Waypoint[] {
  const out: Waypoint[] = [];
  for (const x of list) {
    const pos = toPos(x);
    const id = String(x.id ?? '').toUpperCase();
    if (pos && id) out.push({ id, kind: 'fix', name: 'Fix', pos });
  }
  return out;
}

/** Airport answers: `asked` maps the id the API answers with (KACT) to the one you typed (ACT). */
export function readAirports(list: PlaceJson[], asked: Record<string, string>): Waypoint[] {
  const out: Waypoint[] = [];
  for (const x of list) {
    const pos = toPos(x);
    const ids = [x.icaoId, x.id, x.faaId].map((v) => String(v ?? '').toUpperCase()).filter(Boolean);
    const typed = ids.map((v) => asked[v]).find(Boolean);
    if (!pos || !typed) continue;
    out.push({ id: typed, kind: 'airport', name: x.name || x.site ? titleCase(String(x.name ?? x.site)) : undefined, pos });
  }
  return out;
}

// ---------- Looking them up ----------

// 2: navaids are no longer kept here (they come from the list), and older entries may hold
// an airport looked up only because the navaid lookup was empty.
const CACHE = 'runup.waypoints2';

type NavaidRow = [string, string, string, number, number];

/** The list's rows → waypoints: "Seminole VORTAC". */
export function navaidsFromRows(rows: NavaidRow[]): Waypoint[] {
  return rows.map(([id, name, type, lat, lon]) => ({ id, kind: 'navaid', type, name: `${titleCase(name)} ${type}`, pos: { lat, lon } }));
}

let navaidList: Promise<Waypoint[]> | null = null;

/** Every US VOR, NDB, TACAN... Loaded the first time it's needed (about 120 KB), then kept. */
export function allNavaids(): Promise<Waypoint[]> {
  navaidList ??= import('../data/navaids.json')
    .then((m) => navaidsFromRows((m.default as unknown as { navaids: NavaidRow[] }).navaids))
    .catch(() => { navaidList = null; return []; });
  return navaidList;
}

async function getList(path: string): Promise<PlaceJson[]> {
  try {
    const r = await fetch(path);
    if (!r.ok || r.status === 204) return [];
    const d = JSON.parse(await r.text());
    return Array.isArray(d) ? d : [];
  } catch {
    return [];
  }
}

/** Every place each id could be (empty list = not found). Never throws. */
export async function lookupWaypoints(ids: string[]): Promise<Record<string, Waypoint[]>> {
  const cache = readJson<Record<string, Waypoint[]>>(CACHE, {});
  const navaids = ids.some((id) => kindsFor(id).includes('navaid')) ? await allNavaids() : [];
  const nav = (id: string) => (isPointId(id) ? pointWaypoint(id) : kindsFor(id).includes('navaid') ? navaids.filter((w) => w.id === id) : []);
  // Ids that are a navaid on the list aren't looked up as airports too (ACT = the VOR).
  const want = [...new Set(ids)].filter((id) => !isPointId(id) && !cache[id]?.length && !nav(id).length);
  if (want.length) {
    const fixes = want.filter((id) => kindsFor(id).includes('fix'));
    const asked: Record<string, string> = {};
    for (const id of want.filter((id) => kindsFor(id).includes('airport'))) {
      asked[id] = id;
      if (/^[A-Z]{3}$/.test(id)) asked[`K${id}`] = id;
    }
    const [f, a] = await Promise.all([
      fixes.length ? getList(`/api/fixes?ids=${fixes.join(',')}`) : [],
      Object.keys(asked).length ? getList(`/api/data/airport?ids=${Object.keys(asked).join(',')}&format=json`) : [],
    ]);
    const found = [...readFixes(f), ...readAirports(a, asked)];
    for (const id of want) {
      const mine = found.filter((w) => w.id === id && kindsFor(id).includes(w.kind));
      if (mine.length) cache[id] = mine;
    }
    writeJson(CACHE, cache);
  }
  return Object.fromEntries(ids.map((id) => [id, [...nav(id), ...(cache[id] ?? [])]]));
}

/**
 * The waypoint each id means: the most likely kind first (a navaid before an airport
 * for "ACT"), then the one closest to the point before it. null = not found.
 */
export function pickWaypoints(ids: string[], found: Record<string, Waypoint[]>, from: LatLon): (Waypoint | null)[] {
  let prev = from;
  return ids.map((id) => {
    const list = found[id] ?? [];
    for (const kind of kindsFor(id)) {
      const same = list.filter((w) => w.kind === kind);
      if (!same.length) continue;
      const best = same.reduce((a, b) => (distanceNm(prev, b.pos) < distanceNm(prev, a.pos) ? b : a));
      prev = best.pos;
      return best;
    }
    return null;
  });
}

// ---------- Legs ----------

export interface RoutePoint {
  id: string;
  pos: LatLon;
}

export interface Leg {
  from: string;
  to: string;
  a: LatLon;
  b: LatLon;
  distanceNm: number;
  courseTrue: number;
}

export function legsOf(points: RoutePoint[]): Leg[] {
  const out: Leg[] = [];
  for (let k = 1; k < points.length; k++) {
    const a = points[k - 1], b = points[k];
    out.push({ from: a.id, to: b.id, a: a.pos, b: b.pos, distanceNm: distanceNm(a.pos, b.pos), courseTrue: courseTrue(a.pos, b.pos) });
  }
  return out;
}

/** "KAUS → CWK → ACT → KDAL" */
export const routeText = (from: string, via: string[], to: string) => [from, ...via, to].join(' → ');

// ---------- Navaids near the route (for their NOTAMs) ----------

export interface NearNavaid extends Waypoint {
  offRouteNm: number;
  alongNm: number;
  /** You used it as a waypoint. */
  waypoint: boolean;
}

/** At most this many navaids are checked. */
export const MAX_NAVAIDS = 40;

/** VORs (VOR, VORTAC, VOR/DME) and NDBs: the navaids a VFR pilot might tune. */
export const isVorOrNdb = (type: string | undefined) => !!type && /VOR|NDB/.test(type);


/** The navaids from `found`, near the path, nearest the departure first; waypoint navaids always. */
export function nearNavaids(found: Waypoint[], path: LatLon[], nm: number, waypoints: Waypoint[]): NearNavaid[] {
  const out: NearNavaid[] = [];
  const seen = new Set<string>();
  for (const w of waypoints.filter((x) => x.kind === 'navaid')) {
    if (seen.has(w.id)) continue;
    seen.add(w.id);
    out.push({ ...w, ...place(w.pos), waypoint: true });
  }
  const others: NearNavaid[] = [];
  for (const n of found) {
    if (seen.has(n.id) || !isVorOrNdb(n.type)) continue;
    const at = place(n.pos);
    if (at.offRouteNm > nm) continue;
    seen.add(n.id);
    others.push({ ...n, ...at, waypoint: false });
  }
  others.sort((a, b) => a.offRouteNm - b.offRouteNm);
  return [...out, ...others].slice(0, MAX_NAVAIDS).sort((a, b) => a.alongNm - b.alongNm);

  function place(p: LatLon) {
    const a = alongPathNm(p, path);
    return { offRouteNm: Math.round(a.offNm * 10) / 10, alongNm: Math.round(a.alongNm) };
  }
}

/** The VORs and NDBs near every leg, from Runup's navaid list. Never throws: without the list, only waypoint navaids are checked. */
export async function navaidsNear(path: LatLon[], nm: number, waypoints: Waypoint[]): Promise<NearNavaid[]> {
  const boxes = path.slice(1).map((b, k) => routeBox(path[k], b, nm));
  const inside = (p: LatLon) => boxes.some((x) => p.lat >= x.minLat && p.lat <= x.maxLat && p.lon >= x.minLon && p.lon <= x.maxLon);
  return nearNavaids((await allNavaids()).filter((w) => inside(w.pos)), path, nm, waypoints);
}

/** Does this navaid NOTAM say it's out of service or unusable (fully or in part)? */
export const isOutage = (text: string) => /\b(U\/S|OUT OF SERVICE|OTS|UNUSABLE|UNUSBL|DECOMMISSIONED|NOT AVBL|UNAVBL)\b/i.test(text);
