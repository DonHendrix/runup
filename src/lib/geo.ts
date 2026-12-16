// Distances on the map, in nautical miles.

export interface LatLon {
  lat: number;
  lon: number;
}

const RAD = Math.PI / 180;
const EARTH_NM = 3440.065; // Earth's radius in nautical miles

/** Great-circle distance between two points. */
export function distanceNm(a: LatLon, b: LatLon): number {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_NM * Math.asin(Math.sqrt(h));
}

/**
 * Shortest distance from point p to the straight line from a to b.
 * Uses a flat map around the route, which is accurate enough for
 * "is this airport within 25 nm of my route" at GA trip lengths.
 */
export function distanceToRouteNm(p: LatLon, a: LatLon, b: LatLon): number {
  const midLat = ((a.lat + b.lat) / 2) * RAD;
  // Convert to nm on a flat grid: 1° latitude = 60 nm; 1° longitude = 60 nm × cos(latitude).
  const toXY = (q: LatLon) => ({ x: q.lon * 60 * Math.cos(midLat), y: q.lat * 60 });
  const P = toXY(p), A = toXY(a), B = toXY(b);
  const dx = B.x - A.x, dy = B.y - A.y;
  const len2 = dx * dx + dy * dy;
  // How far along the line the closest point is (0 = at a, 1 = at b).
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / len2));
  return Math.hypot(P.x - (A.x + t * dx), P.y - (A.y + t * dy));
}

/** Latitude/longitude box around the route, padded by `padNm` on every side. */
export function routeBox(a: LatLon, b: LatLon, padNm: number) {
  const latPad = padNm / 60;
  const lonPad = padNm / (60 * Math.cos(((a.lat + b.lat) / 2) * RAD));
  return {
    minLat: Math.min(a.lat, b.lat) - latPad,
    maxLat: Math.max(a.lat, b.lat) + latPad,
    minLon: Math.min(a.lon, b.lon) - lonPad,
    maxLon: Math.max(a.lon, b.lon) + lonPad,
  };
}

/** The point `nm` from p on a true bearing (flat-earth: fine for the short distances in NOTAMs). */
export function offsetNm(p: LatLon, bearingTrue: number, nm: number): LatLon {
  const b = bearingTrue * RAD;
  return { lat: p.lat + (nm * Math.cos(b)) / 60, lon: p.lon + (nm * Math.sin(b)) / (60 * Math.cos(p.lat * RAD)) };
}

/** Initial course from a to b, degrees true. */
export function courseTrue(a: LatLon, b: LatLon): number {
  const y = Math.sin((b.lon - a.lon) * RAD) * Math.cos(b.lat * RAD);
  const x = Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) - Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos((b.lon - a.lon) * RAD);
  return ((Math.atan2(y, x) / RAD) + 360) % 360;
}

// ---- Routes with waypoints: a path of points, departure first ----

/** Total length of a path (departure → waypoints → destination). */
export function pathNm(path: LatLon[]): number {
  let total = 0;
  for (let k = 1; k < path.length; k++) total += distanceNm(path[k - 1], path[k]);
  return total;
}

/** Shortest distance from p to any leg of the path. */
export function distanceToPathNm(p: LatLon, path: LatLon[]): number {
  if (path.length < 2) return path[0] ? distanceNm(p, path[0]) : Infinity;
  let best = Infinity;
  for (let k = 1; k < path.length; k++) best = Math.min(best, distanceToRouteNm(p, path[k - 1], path[k]));
  return best;
}

/** Latitude/longitude box around every point of the path, padded by `padNm`. */
export function pathBox(path: LatLon[], padNm: number) {
  const lats = path.map((p) => p.lat);
  const lons = path.map((p) => p.lon);
  const lo = { lat: Math.min(...lats), lon: Math.min(...lons) };
  const hi = { lat: Math.max(...lats), lon: Math.max(...lons) };
  return routeBox(lo, hi, padNm);
}

/** How far p is from the path, and how far along it (from the departure) its closest point is. */
export function alongPathNm(p: LatLon, path: LatLon[]): { offNm: number; alongNm: number } {
  let best = { offNm: Infinity, alongNm: 0 };
  let start = 0;
  for (let k = 1; k < path.length; k++) {
    const a = path[k - 1], b = path[k];
    const midLat = ((a.lat + b.lat) / 2) * RAD;
    const toXY = (q: LatLon) => ({ x: q.lon * 60 * Math.cos(midLat), y: q.lat * 60 });
    const P = toXY(p), A = toXY(a), B = toXY(b);
    const dx = B.x - A.x, dy = B.y - A.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / len2));
    const off = Math.hypot(P.x - (A.x + t * dx), P.y - (A.y + t * dy));
    const len = distanceNm(a, b);
    if (off < best.offNm) best = { offNm: off, alongNm: start + t * len };
    start += len;
  }
  return best;
}

/** The most points a route may have when it's sent to the NOTAM relay (worker/notams.ts MAX_PATH). */
export const SEND_MAX_PATH = 14;

/**
 * A path with at most `max` points, for sending to the NOTAM and TFR search: the points that
 * bend the route least are left out first (on an airway they're nearly in a straight line).
 * `extraNm` is how far the shorter path strays from the real one at most, so widening the
 * search by it still covers every mile of the real route.
 */
export function fitPath(path: LatLon[], max = SEND_MAX_PATH): { path: LatLon[]; extraNm: number } {
  if (path.length <= max) return { path, extraNm: 0 };
  const keep = [...path];
  while (keep.length > max) {
    let best = 1, bestOff = Infinity;
    for (let k = 1; k < keep.length - 1; k++) {
      const off = distanceToRouteNm(keep[k], keep[k - 1], keep[k + 1]);
      if (off < bestOff) { best = k; bestOff = off; }
    }
    keep.splice(best, 1);
  }
  // Check the real route every 2 NM against the shorter one.
  let extraNm = 0;
  for (let k = 1; k < path.length; k++) {
    const a = path[k - 1], b = path[k];
    const steps = Math.max(1, Math.ceil(distanceNm(a, b) / 2));
    for (let s = 0; s <= steps; s++) {
      const p = { lat: a.lat + ((b.lat - a.lat) * s) / steps, lon: a.lon + ((b.lon - a.lon) * s) / steps };
      extraNm = Math.max(extraNm, distanceToPathNm(p, keep));
    }
  }
  return { path: keep, extraNm };
}

/** The search width for a route sent as `fitPath` made it: whole NM, never narrower than asked. */
export const fitWidthNm = (widthNm: number, extraNm: number) => (extraNm > 0.05 ? Math.ceil(widthNm + extraNm) : widthNm);

/** A route (departure, destination, waypoints) made short enough to send, with its search widened to match. */
export function fitRoute<T extends { from: LatLon; to: LatLon; widthNm: number; path?: LatLon[] }>(route: T): T {
  if (!route.path) return route;
  const fit = fitPath(route.path);
  return fit.path === route.path ? route : { ...route, path: fit.path, widthNm: fitWidthNm(route.widthNm, fit.extraNm) };
}
