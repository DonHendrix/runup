// Bringing a route in from ForeFlight (or another planner) to fill From, To and Via.
//
// Two ways in:
//   - a Garmin flight plan file (.fpl), which ForeFlight exports from its share button. It's a
//     small XML file: a table of waypoints (id, type, lat/long) and the route in order.
//   - route text pasted in, like "KTPL DCT CWK V17 ACT KDAL" or "KTPL 3045N/09712W KDAL".
//
// Runup knows airports, VORs/NDBs and 5-letter fixes by name. A waypoint it can't look up by
// name (a user waypoint, a VRP...) comes in as its lat/long point ("3045N09712W"), so nothing
// is left out of the route. Airways in pasted text (CWK V17 ACT) are filled in with the points
// along them (airways.ts). Departure/arrival procedures are left out with a warning.
import { expandAirways, looksLikeAirway, type AirwayTable } from './airways';
import { isPointId, MAX_VIA, pointId } from './route';

export interface ImportedRoute {
  from: string;
  to: string;
  /** Waypoint ids for the Via box, in order. */
  via: string[];
  /** Things to tell you: what was left out or changed. */
  warnings: string[];
  /** Good to know, nothing wrong: the airways that were filled in. */
  info?: string[];
}

/** What the From and To boxes take. */
const AIRPORT_ID = /^[A-Z0-9]{4}$/;
/** An FAA airport id with no ICAO id (1R8, T82): comes in, but Runup can't brief it yet. */
const FAA_ONLY_ID = /^(?=[A-Z]*\d)[A-Z0-9]{3}$/;

/**
 * A file's bytes as text. ForeFlight saves .fpl files as UTF-16 (two bytes a letter, with a
 * byte-order mark first), not the usual UTF-8, so the first bytes say how to read it.
 */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes.subarray(3));
  // UTF-16 without the mark: every other byte is zero for plain text.
  if (bytes.length >= 4 && bytes[0] !== 0 && bytes[1] === 0 && bytes[3] === 0) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes.length >= 4 && bytes[0] === 0 && bytes[2] === 0 && bytes[1] !== 0) return new TextDecoder('utf-16be').decode(bytes);
  return new TextDecoder('utf-8').decode(bytes);
}

/** A warning for each end that the From / To box can't take yet. */
function endWarnings(from: string, to: string): string[] {
  return [...new Set([from, to])].filter((id) => !AIRPORT_ID.test(id)).map((id) =>
    `${id} has no 4-character ICAO id (like KTPL), and Runup can only brief airports that have one for now. Put a nearby airport with weather in ${id === from ? 'From' : 'To'} instead.`);
}
/** What Runup can look up by name (see kindsFor in route.ts). */
const NAMED = /^[A-Z0-9]{2,5}$/;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function finish(from: string, to: string, via: string[], warnings: string[]): ImportedRoute {
  warnings.unshift(...endWarnings(from, to));
  // ForeFlight repeats nothing, but a pasted route might start or end with the airport twice.
  const inner = via.filter((id, k) => !(k === 0 && id === from) && !(k === via.length - 1 && id === to));
  if (inner.length > MAX_VIA) {
    warnings.push(`The route has ${inner.length} waypoints; Runup takes ${MAX_VIA}, so the last ${plural(inner.length - MAX_VIA, 'waypoint')} before ${to} ${inner.length - MAX_VIA === 1 ? 'was' : 'were'} left out. Check the route.`);
  }
  return { from, to, via: inner.slice(0, MAX_VIA), warnings };
}

// ---------- Garmin .fpl ----------

const tag = (xml: string, name: string) => {
  const m = new RegExp(`<(?:\\w+:)?${name}>\\s*([^<]*?)\\s*</(?:\\w+:)?${name}>`, 'i').exec(xml);
  return m ? m[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : '';
};
const blocks = (xml: string, name: string) =>
  [...xml.matchAll(new RegExp(`<(?:\\w+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'gi'))].map((m) => m[1]);

interface FplWaypoint { id: string; type: string; lat: number; lon: number }

/** Reads a Garmin .fpl file. Throws an Error with a plain message if it isn't one. */
export function parseFpl(xml: string): ImportedRoute {
  if (!/<(?:\w+:)?flight-plan[\s>]/i.test(xml)) throw new Error('That file isn’t a Garmin flight plan (.fpl).');
  const table = new Map<string, FplWaypoint>();
  for (const b of blocks(xml, 'waypoint')) {
    const id = tag(b, 'identifier').toUpperCase();
    const type = tag(b, 'type').toUpperCase();
    table.set(`${id}|${type}`, { id, type, lat: Number(tag(b, 'lat')), lon: Number(tag(b, 'lon')) });
    if (!table.has(id)) table.set(id, { id, type, lat: Number(tag(b, 'lat')), lon: Number(tag(b, 'lon')) });
  }
  const points: FplWaypoint[] = [];
  for (const b of blocks(xml, 'route-point')) {
    const id = tag(b, 'waypoint-identifier').toUpperCase();
    const type = tag(b, 'waypoint-type').toUpperCase();
    const w = table.get(`${id}|${type}`) ?? table.get(id);
    if (w) points.push(w);
  }
  if (points.length < 2) throw new Error('That flight plan has no route in it (it needs at least a departure and a destination).');

  const warnings: string[] = [];
  const ends = (w: FplWaypoint, which: string) => {
    if (w.type === 'AIRPORT' && (AIRPORT_ID.test(w.id) || FAA_ONLY_ID.test(w.id))) return w.id;
    throw new Error(`The flight plan ${which} at ${w.id || 'a point'}, which isn’t an airport. Runup needs the route to start and end at airports.`);
  };
  const from = ends(points[0], 'starts');
  const to = ends(points[points.length - 1], 'ends');

  const okPos = (w: FplWaypoint) => Number.isFinite(w.lat) && Number.isFinite(w.lon) && Math.abs(w.lat) <= 90 && Math.abs(w.lon) <= 180 && (w.lat !== 0 || w.lon !== 0);
  let asPoints = 0;
  const via: string[] = [];
  for (const w of points.slice(1, -1)) {
    const byName = w.type !== 'USER WAYPOINT' && NAMED.test(w.id) && !isPointId(w.id);
    if (byName) via.push(w.id);
    else if (okPos(w)) { via.push(pointId(w)); asPoints++; }
    else warnings.push(`${w.id || 'A waypoint'} was left out: the file gives no position for it.`);
  }
  if (asPoints) warnings.push(`${plural(asPoints, 'waypoint')} (your own user waypoints or other points) came in as lat/long points.`);
  return finish(from, to, via, warnings);
}

// ---------- Pasted route text ----------

/** BLUBL3, JPOOL1, TTT2: a departure or arrival procedure (letters and a number at the end). */
const PROCEDURE = /^[A-Z]{3,6}\d[A-Z]?$/;
/** 3045N/09712W, 3045N09712W, 304512N/0971230W */
const DMS = /^(\d{4}|\d{6})([NS])\/?(\d{5}|\d{7})([EW])$/;
/** N3045/W09712, or with decimals N30.75/W097.2 */
const HEMI_FIRST = /^([NS])(\d{1,2}(?:\.\d+)?|\d{4}(?:\.\d+)?)\/?([EW])(\d{1,3}(?:\.\d+)?|\d{5}(?:\.\d+)?)$/;
/** 30.75/-97.2 */
const DECIMAL = /^(-?\d{1,2}\.\d+)\/(-?\d{1,3}\.\d+)$/;

/** "N3045" style: DDMM (or DDDMM) with optional decimal minutes, or plain decimal degrees. */
function hemiValue(text: string, degDigits: number): number {
  const [whole] = text.split('.');
  if (whole.length === degDigits + 2) return +text.slice(0, degDigits) + +text.slice(degDigits) / 60;
  return +text;
}

/** One token as a lat/long point id, or null if it isn't one. */
function pointToken(t: string): string | null {
  let m = DMS.exec(t);
  if (m) return `${m[1]}${m[2]}${m[3]}${m[4]}`;
  m = HEMI_FIRST.exec(t);
  if (m) {
    const lat = hemiValue(m[2], 2) * (m[1] === 'S' ? -1 : 1);
    const lon = hemiValue(m[4], 3) * (m[3] === 'W' ? -1 : 1);
    return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? pointId({ lat, lon }) : null;
  }
  m = DECIMAL.exec(t);
  if (m) {
    const lat = +m[1], lon = +m[2];
    return Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? pointId({ lat, lon }) : null;
  }
  return null;
}

/**
 * Reads a pasted route, filling in any airways from `airways` (allAirways()). Throws an Error
 * with a plain message if it can't be used.
 */
export function parseRouteText(text: string, airways: AirwayTable = {}): ImportedRoute {
  const raw = text.toUpperCase()
    .replace(/(\d)\s*\/\s*(\d)/g, '$1/$2') // "3045N / 09712W" stays one token
    .split(/[\s,;>]+|(?<![\dNSEW.])-(?!\d)|→/)
    .map((t) => t.trim().replace(/^\+|\.$/g, ''))
    .filter(Boolean);
  const warnings: string[] = [];
  const procedures: string[] = [], unknown: string[] = [];
  const ids: string[] = [];
  for (const t of raw) {
    if (t === 'DCT' || t === 'DIRECT') continue;
    // A cruise speed/altitude group like N0110A065, or an altitude like 065 / A065 / 6500.
    if (/^[NKM]\d{3,4}[AFSM]\d{3,4}$/.test(t) || /^[AF]?\d{3,5}$/.test(t)) continue;
    const point = pointToken(t);
    if (point) { ids.push(point); continue; }
    if (airways[t] || looksLikeAirway(t)) { ids.push(t); continue; } // filled in below
    if (PROCEDURE.test(t)) { procedures.push(t); continue; }
    if (NAMED.test(t)) { ids.push(t); continue; }
    unknown.push(t);
  }
  if (ids.length < 2) throw new Error('Paste a route with at least a departure and a destination airport, like "KTPL CWK ACT KDAL".');
  const from = ids[0], to = ids[ids.length - 1];
  for (const [id, which] of [[from, 'first'], [to, 'last']] as const) {
    if (!AIRPORT_ID.test(id) && !FAA_ONLY_ID.test(id)) throw new Error(`The ${which} item, ${id}, isn’t a 4-character airport id. Start and end the route with airports (KTPL, not TPL).`);
  }
  const route = expandAirways(ids, airways);
  warnings.push(...route.warnings);
  if (procedures.length) warnings.push(`${procedures.join(', ')} left out: departure and arrival procedures aren’t followed, only their named points.`);
  if (unknown.length) warnings.push(`Not understood and left out: ${unknown.join(', ')}.`);
  const r = finish(from, to, route.ids.slice(1, -1), warnings);
  return route.filled.length ? { ...r, info: [`Airways filled in: ${route.filled.join('; ')}.`] } : r;
}

/** A file you picked or dropped: .fpl (or any Garmin flight-plan XML), else its text is read as a route. */
export function parseRouteFile(name: string, body: string, airways: AirwayTable = {}): ImportedRoute {
  if (/\.(fpl|xml)$/i.test(name) || /<(?:\w+:)?flight-plan[\s>]/i.test(body)) return parseFpl(body);
  if (/\.(kml|gpx)$/i.test(name)) throw new Error('Runup reads ForeFlight’s .fpl export (Garmin flight plan), not KML or GPX. In ForeFlight, share the route as a .fpl file instead.');
  return parseRouteText(body, airways);
}
