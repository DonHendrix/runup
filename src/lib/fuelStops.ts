// Fuel stops: which airports along the route sell your fuel, and which stop (or two)
// gets you there with your reserve, adding the least time.
//
// The airports come from the FAA's airport data (src/data/fuelAirports.json, made by
// scripts/fuel-airports-to-json.py). Planning each flight is done by the caller (the
// `plan` function given to searchStops), so this file has no weather or POH maths in it.
import { ELEVATION_UNITS, type StationData } from './api';
import type { FuelType } from './aircraft';
import { distanceNm, type LatLon } from './geo';

export interface FaRunway {
  id: string;
  lengthFt: number;
  widthFt: number;
  /** FAA surface: ASPH, CONC, TURF, ASPH-TURF… */
  surface: string;
  lit: boolean;
  /** True heading of the first end, when known. */
  trueHdg: number | null;
}

export interface FuelAirport {
  id: string;
  name: string;
  pos: LatLon;
  elevFt: number;
  /** The FAA's list: 100LL, A, A+, MOGAS, UL94… */
  fuel: string[];
  runways: FaRunway[];
}

type Row = [string, string, number, number, number, string, [string, number, number, string, number, number | null][]];

const titleCase = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());

export function airportsFromRows(rows: Row[]): FuelAirport[] {
  return rows.map(([id, name, lat, lon, elevFt, fuel, rws]) => ({
    id, name: titleCase(name), pos: { lat, lon }, elevFt, fuel: fuel.split(',').map((f) => f.trim()).filter(Boolean),
    runways: rws.map(([rid, lengthFt, widthFt, surface, lit, hdg]) => ({ id: rid, lengthFt, widthFt, surface, lit: !!lit, trueHdg: hdg })),
  }));
}

let list: Promise<{ airports: FuelAirport[]; cycle: string }> | null = null;

/** Every public US airport that sells fuel. Loaded the first time it's needed (about 120 KB), then kept. */
export function allFuelAirports(): Promise<{ airports: FuelAirport[]; cycle: string }> {
  list ??= import('../data/fuelAirports.json')
    .then((m) => {
      const d = m.default as unknown as { airports: Row[]; cycle: string };
      return { airports: airportsFromRows(d.airports), cycle: d.cycle };
    })
    .catch(() => { list = null; return { airports: [], cycle: '' }; });
  return list;
}

/** The FAA fuel codes your aircraft can use. Avgas: 100LL, 100, UL91/94/100 (not MOGAS: that needs an STC). */
export function sellsFuel(fuel: string[], type: FuelType): boolean {
  return fuel.some((f) => (type === 'jetA' ? /^(A$|A[+1]|J)/.test(f) : /^(100LL|100|UL9[14]|UL100)$/.test(f)));
}

/** Asphalt, concrete or porous mix (not turf, gravel, dirt or water). */
export const isHard = (surface: string) => /^(ASPH|CONC|PEM)/i.test(surface.trim());

/** Hard runways, and only lit ones when it's dark. */
export function usableRunways(a: FuelAirport, night: boolean): FaRunway[] {
  return a.runways.filter((r) => isHard(r.surface) && (!night || r.lit));
}

/** The airport as the briefing's weather/runway data looks, from the FAA list (for when the weather service has none). */
export function asStation(a: FuelAirport, runways = a.runways): StationData {
  return {
    airport: {
      icaoId: a.id,
      name: a.name,
      lat: a.pos.lat,
      lon: a.pos.lon,
      elev: ELEVATION_UNITS === 'meters' ? a.elevFt / 3.28084 : a.elevFt,
      runways: runways.map((r) => ({ id: r.id, alignment: r.trueHdg, dimension: `${r.lengthFt}x${r.widthFt}`, surface: r.surface })),
    },
  };
}

/** AirNav's page for the airport, where pilots report fuel prices (a link only; nothing is copied). */
export const airnavUrl = (id: string) => `https://www.airnav.com/airport/${encodeURIComponent(id)}`;

// ---------- Along the route ----------

/** Stops are looked for this close to the route. */
export const CORRIDOR_NM = 30;
/** …and not this close to the departure or destination (there'd be no point). */
export const END_GAP_NM = 20;
/** How many single stops are worked out in full (closest to the route first). */
export const MAX_SINGLE = 60;
/** For two stops: the first stops tried (the furthest you can reach), and the second stops after each. */
export const MAX_FIRST = 6;
export const MAX_SECOND = 25;
/** How many stop choices the card shows. */
export const SHOW_STOPS = 5;
/** Stops within this many minutes of the quickest count as taking the same time (then: the most even split wins). */
export const SAME_TIME_MIN = 10;
/** Longest flights within this many minutes count as equally even (then: the most fuel left wins). */
export const EVEN_MIN = 10;
/** The list shows stops at least this far apart along the route first, so you see a spread of choices. */
export const SPREAD_NM = 40;

export interface StopCandidate {
  a: FuelAirport;
  /** Distance along the route to the point closest to the airport. */
  alongNm: number;
  /** Distance off the route. */
  offNm: number;
  /** How many waypoints (Via) come before it. */
  insertAt: number;
}

/** Airports near the route, ordered along it. `path` is departure, waypoints, destination. */
export function corridor(airports: FuelAirport[], path: LatLon[], exclude: string[], maxOffNm = CORRIDOR_NM): StopCandidate[] {
  if (path.length < 2) return [];
  // Distance along the route to each waypoint.
  const at: number[] = [0];
  for (let k = 1; k < path.length; k++) at.push(at[k - 1] + distanceNm(path[k - 1], path[k]));
  const total = at[at.length - 1];
  const skip = new Set(exclude.map((x) => x.toUpperCase()));
  const out: StopCandidate[] = [];
  for (const a of airports) {
    if (skip.has(a.id) || skip.has(a.id.replace(/^K/, ''))) continue;
    const near = closest(a.pos, path, at);
    if (near.offNm > maxOffNm || near.alongNm < END_GAP_NM || near.alongNm > total - END_GAP_NM) continue;
    const insertAt = at.slice(1, -1).filter((x) => x < near.alongNm).length;
    out.push({ a, ...near, insertAt });
  }
  return out.sort((x, y) => x.alongNm - y.alongNm);
}

const RAD = Math.PI / 180;

function closest(p: LatLon, path: LatLon[], at: number[]): { offNm: number; alongNm: number } {
  let best = { offNm: Infinity, alongNm: 0 };
  for (let k = 1; k < path.length; k++) {
    const a = path[k - 1], b = path[k];
    const midLat = ((a.lat + b.lat) / 2) * RAD;
    const xy = (q: LatLon) => ({ x: q.lon * 60 * Math.cos(midLat), y: q.lat * 60 });
    const P = xy(p), A = xy(a), B = xy(b);
    const dx = B.x - A.x, dy = B.y - A.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / len2));
    const off = Math.hypot(P.x - (A.x + t * dx), P.y - (A.y + t * dy));
    if (off < best.offNm) best = { offNm: off, alongNm: at[k - 1] + t * (at[k] - at[k - 1]) };
  }
  return best;
}

// ---------- Choosing ----------

export type Status = 'ok' | 'caution' | 'fail';

/** One flight of the trip, as the caller planned it. */
export interface FlightResult {
  from: string;
  to: string;
  departSec: number;
  arriveSec: number;
  /** Takeoff to landing. */
  timeMin: number;
  /** Climb + cruise. */
  tripGal: number;
  /** Fuel at takeoff (on board, before taxi). */
  onBoardGal: number;
  landingGal: number;
  altitude: number | null;
  status: Status;
  /** Why it isn't ok (fuel, W&B, runway…). */
  reasons: string[];
}

export interface TripPlan {
  flights: FlightResult[];
  /** Departure to destination, with the time on the ground at each stop. */
  totalMin: number;
  status: Status;
}

export interface StopOption {
  stops: StopCandidate[];
  trip: TripPlan;
  /** Compared with the trip with no stop (or, if that can't be worked out, the quickest choice). */
  addedMin: number;
}

const worst = (list: Status[]): Status => (list.includes('fail') ? 'fail' : list.includes('caution') ? 'caution' : 'ok');

/** Puts flights together into a trip. */
export function tripOf(flights: FlightResult[], groundMin: number): TripPlan {
  const air = flights.reduce((t, f) => t + f.timeMin, 0);
  return { flights, totalMin: air + groundMin * Math.max(0, flights.length - 1), status: worst(flights.map((f) => f.status)) };
}

/**
 * Tries stops along the route and returns the ones that work (every flight keeps your reserve and
 * passes the other checks), best first: comfortably above your reserve, then the least time added
 * (within SAME_TIME_MIN), then the most fuel left at the tightest landing. One stop if any works, else two.
 * `plan` works out the whole trip with those stops (null = it can't).
 */
export function searchStops(cands: StopCandidate[], plan: (stops: StopCandidate[]) => TripPlan | null, opts: { directMin: number | null; maxStops?: number }): { options: StopOption[]; tried: number; stops: number } {
  const maxStops = opts.maxStops ?? 2;
  const byOff = [...cands].sort((x, y) => x.offNm - y.offNm).slice(0, MAX_SINGLE);
  let tried = 0;
  const singles: { c: StopCandidate; trip: TripPlan }[] = [];
  for (const c of byOff) {
    const trip = plan([c]);
    tried++;
    if (trip) singles.push({ c, trip });
  }
  const base = (opts.directMin ?? null);
  const finish = (list: { stops: StopCandidate[]; trip: TripPlan }[], stops: number) => {
    const good = list.filter((x) => x.trip.status !== 'fail');
    const zero = base ?? Math.min(...good.map((x) => x.trip.totalMin));
    const quickest = Math.min(...good.map((x) => x.trip.totalMin));
    // Within a few minutes, stops cost about the same time; then the one that splits the trip most
    // evenly (the shortest longest flight: not a stop just after takeoff), then the most fuel left.
    const rank = (o: StopOption) => [
      o.trip.status === 'ok' ? 0 : 1,
      o.trip.totalMin <= quickest + SAME_TIME_MIN ? 0 : 1 + Math.floor((o.trip.totalMin - quickest - SAME_TIME_MIN) / SAME_TIME_MIN),
      Math.round(Math.max(...o.trip.flights.map((f) => f.timeMin)) / EVEN_MIN),
      -Math.min(...o.trip.flights.map((f) => f.landingGal)),
      o.addedMin,
    ];
    const byRank = (p: StopOption, q: StopOption) => {
      const a = rank(p), b = rank(q);
      for (let k = 0; k < a.length; k++) if (a[k] !== b[k]) return a[k] - b[k];
      return 0;
    };
    return { options: good.map((x) => ({ ...x, addedMin: x.trip.totalMin - zero })).sort(byRank), tried, stops };
  };
  const one = finish(singles.map((x) => ({ stops: [x.c], trip: x.trip })), 1);
  if (one.options.length || maxStops < 2) return one;

  // Two stops: the first ones you can reach, furthest along first, then a second stop after each.
  const firsts = singles.filter((x) => x.trip.flights[0]?.status !== 'fail').sort((p, q) => q.c.alongNm - p.c.alongNm).slice(0, MAX_FIRST);
  const pairs: { stops: StopCandidate[]; trip: TripPlan }[] = [];
  for (const f of firsts) {
    const seconds = cands.filter((c) => c.alongNm > f.c.alongNm + END_GAP_NM).sort((x, y) => x.offNm - y.offNm).slice(0, MAX_SECOND);
    for (const s of seconds) {
      const trip = plan([f.c, s]);
      tried++;
      if (trip) pairs.push({ stops: [f.c, s], trip });
    }
  }
  return finish(pairs, 2);
}

/** Up to `n` options, best first, preferring stops spread along the route (then the rest, in order). */
export function spread(options: StopOption[], n = SHOW_STOPS, apartNm = SPREAD_NM): StopOption[] {
  const out: StopOption[] = [];
  for (const o of options) {
    if (out.length >= n) break;
    if (out.every((x) => Math.abs(x.stops[0].alongNm - o.stops[0].alongNm) >= apartNm)) out.push(o);
  }
  for (const o of options) {
    if (out.length >= n) break;
    if (!out.includes(o)) out.push(o);
  }
  return options.filter((o) => out.includes(o));
}

/** Which option gets the ★: the first (best) one. */
export function pickStar(options: StopOption[]): { index: number; why: string } | null {
  return options.length ? { index: 0, why: 'little extra time, and it splits the trip most evenly' } : null;
}

/** The route's points in order with the stops put in: departure, waypoints and stops, destination. */
export function withStops<T>(from: T, via: T[], to: T, stops: { insertAt: number; point: T }[]): { points: T[]; stopAt: number[] } {
  const points: T[] = [from];
  const stopAt: number[] = [];
  const sorted = [...stops].sort((a, b) => a.insertAt - b.insertAt);
  let s = 0;
  for (let k = 0; k <= via.length; k++) {
    while (s < sorted.length && sorted[s].insertAt === k) {
      stopAt.push(points.length);
      points.push(sorted[s++].point);
    }
    if (k < via.length) points.push(via[k]);
  }
  while (s < sorted.length) { stopAt.push(points.length); points.push(sorted[s++].point); }
  points.push(to);
  return { points, stopAt };
}

/** Splits the route at the stops: [[departure, …, stop 1], [stop 1, …, stop 2], …]. */
export function splitAtStops<T>(points: T[], stopAt: number[]): T[][] {
  const cuts = [0, ...stopAt, points.length - 1];
  const out: T[][] = [];
  for (let k = 1; k < cuts.length; k++) out.push(points.slice(cuts[k - 1], cuts[k] + 1));
  return out;
}

// ---------- "Fuel not available" NOTAMs ----------

/** A NOTAM saying fuel isn't available (all of it, or your kind). */
export function isFuelOutage(text: string, type: FuelType): boolean {
  const t = text.toUpperCase();
  if (!/\b(FUEL|100LL|AVGAS|JET ?A|JETA|UL94|SELF ?SERVE|SELF-SERVE)\b/.test(t)) return false;
  if (!/\b(NOT AVBL|UNAVBL|NOT AVAILABLE|UNAVAILABLE|U\/S|OTS|OUT OF SERVICE|UNUSABLE|UNUSBL|CLSD|CLOSED)\b/.test(t)) return false;
  // Only the other kind of fuel named? Then it isn't yours.
  const avgas = /\b(100LL|AVGAS|UL94|100 ?LL)\b/.test(t);
  const jet = /\b(JET ?A|JETA)\b/.test(t);
  if (type === 'avgas' && jet && !avgas) return false;
  if (type === 'jetA' && avgas && !jet) return false;
  return true;
}
