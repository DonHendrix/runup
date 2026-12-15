// Shapes on the map (circles and polygons) and whether a route goes near them.
// Used by the Worker for NOTAMs and TFRs, and by the app for SIGMETs, AIRMETs and the map.
import { distanceNm, type LatLon } from './geo';

const RAD = Math.PI / 180;

/** A circle (center + radius in NM) or a polygon (points), all as [lat, lon]. */
export interface Shape {
  c?: [number, number];
  r?: number;
  p?: [number, number][];
}

export interface Box { minLat: number; maxLat: number; minLon: number; maxLon: number }


export function shapeBox(s: Shape): Box {
  if (s.c) {
    const r = s.r ?? 0;
    const lonPad = r / (60 * Math.max(0.01, Math.cos(s.c[0] * RAD)));
    return { minLat: s.c[0] - r / 60, maxLat: s.c[0] + r / 60, minLon: s.c[1] - lonPad, maxLon: s.c[1] + lonPad };
  }
  const lats = s.p!.map((p) => p[0]);
  const lons = s.p!.map((p) => p[1]);
  return { minLat: Math.min(...lats), maxLat: Math.max(...lats), minLon: Math.min(...lons), maxLon: Math.max(...lons) };
}

// ---- Is it near the route? Worked on a flat map around the route (like the map's nearby airports). ----

export interface RouteHit {
  offRouteNm: number; // 0 = the route goes through it
  alongNm: number; // how far after departure
  direction: string; // which side of the route, e.g. "north"
}

const COMPASS = ['east', 'northeast', 'north', 'northwest', 'west', 'southwest', 'south', 'southeast'];

export function checkRoute(s: Shape, a: LatLon, b: LatLon, widthNm: number): RouteHit | null {
  const k = Math.cos(((a.lat + b.lat) / 2) * RAD);
  const xy = ([lat, lon]: [number, number]) => ({ x: lon * 60 * k, y: lat * 60 });
  const A = xy([a.lat, a.lon]), B = xy([b.lat, b.lon]);
  const dx = B.x - A.x, dy = B.y - A.y;
  const len2 = dx * dx + dy * dy;
  const len = Math.sqrt(len2);
  const nearest = (P: { x: number; y: number }) => {
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / len2));
    const Q = { x: A.x + t * dx, y: A.y + t * dy };
    return { t, Q, d: Math.hypot(P.x - Q.x, P.y - Q.y) };
  };

  let off: number;
  let at: { t: number; Q: { x: number; y: number } };
  let center: { x: number; y: number };
  if (s.c) {
    center = xy(s.c);
    const n = nearest(center);
    off = Math.max(0, n.d - (s.r ?? 0));
    at = n;
  } else {
    const P = s.p!.map(xy);
    center = { x: P.reduce((t, p) => t + p.x, 0) / P.length, y: P.reduce((t, p) => t + p.y, 0) / P.length };
    if (crosses(P, A, B) || inside(P, A) || inside(P, B)) {
      off = 0;
      at = nearest(center);
    } else {
      // Closest vertex to the route, or route end to an edge.
      let best = { d: Infinity, t: 0, Q: A };
      for (const p of P) { const n = nearest(p); if (n.d < best.d) best = n; }
      for (const [E, t] of [[A, 0], [B, 1]] as const) {
        for (let i = 0; i < P.length; i++) {
          const d = segDist(E, P[i], P[(i + 1) % P.length]);
          if (d < best.d) best = { d, t, Q: E };
        }
      }
      off = best.d;
      at = best;
    }
  }
  if (off > widthNm) return null;
  const ang = Math.atan2(center.y - at.Q.y, center.x - at.Q.x) / RAD;
  const dir = Math.hypot(center.y - at.Q.y, center.x - at.Q.x) < 0.5 ? 'on the route' : COMPASS[Math.round(((ang + 360) % 360) / 45) % 8];
  return { offRouteNm: Math.round(off * 10) / 10, alongNm: Math.round(at.t * len), direction: dir };
}

function segDist(P: { x: number; y: number }, A: { x: number; y: number }, B: { x: number; y: number }) {
  const dx = B.x - A.x, dy = B.y - A.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((P.x - A.x) * dx + (P.y - A.y) * dy) / len2));
  return Math.hypot(P.x - (A.x + t * dx), P.y - (A.y + t * dy));
}

type Pt = { x: number; y: number };
const cross = (o: Pt, a: Pt, b: Pt) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

function crosses(P: Pt[], A: Pt, B: Pt) {
  for (let i = 0; i < P.length; i++) {
    const C = P[i], D = P[(i + 1) % P.length];
    if (cross(A, B, C) * cross(A, B, D) <= 0 && cross(C, D, A) * cross(C, D, B) <= 0) {
      // Skip the degenerate case of parallel, non-touching lines.
      if (cross(A, B, C) !== 0 || cross(A, B, D) !== 0 || segDist(C, A, B) === 0 || segDist(D, A, B) === 0) return true;
    }
  }
  return false;
}

function inside(P: Pt[], Q: Pt) {
  let yes = false;
  for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
    if ((P[i].y > Q.y) !== (P[j].y > Q.y) && Q.x < ((P[j].x - P[i].x) * (Q.y - P[i].y)) / (P[j].y - P[i].y) + P[i].x) yes = !yes;
  }
  return yes;
}


/** Is the shape near any leg? The closest leg wins; alongNm counts from the departure along the legs. */
export function checkPath(shape: Shape, path: LatLon[], width: number): RouteHit | null {
  let best: RouteHit | null = null;
  let start = 0;
  for (let k = 1; k < path.length; k++) {
    const hit = checkRoute(shape, path[k - 1], path[k], width);
    if (hit && (!best || hit.offRouteNm < best.offRouteNm)) best = { ...hit, alongNm: Math.round(start + hit.alongNm) };
    start += distanceNm(path[k - 1], path[k]);
  }
  return best;
}
