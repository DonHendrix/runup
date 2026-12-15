// Where a NOTAM is, and whether it is near a route.
//
// Airspace NOTAMs (TFRs, drone areas, parachute jumping, ...) are usually filed
// under a center (ZHU) or as FDC NOTAMs, not under an airport, so a briefing
// can only find them by position. Positions come from:
//   - the FAA's shape, when it sends one (a polygon or a circle), or
//   - coordinates in the text: "1.5NM RADIUS OF 430205N0753903W", or a list of
//     points ("430000N0750000W TO 431000N0750000W TO ...").
// NOTAMs that only give a place relative to a navaid ("12NM NW VGC", "3NM RADIUS OF
// ACT VOR") keep that reference (navaidRef), and a briefing places them once it knows
// where the navaid is. NOTAMs with no place at all can't be put on a route.
import type { Shape } from '../src/lib/shapes';

export { checkRoute, shapeBox, type Box, type RouteHit, type Shape } from '../src/lib/shapes';

const MAX_POINTS = 200;

/** Is this the kind of NOTAM that matters along a route (not at an airport)? */
export function isRouteKind(raw: string): boolean {
  if (/^!FDC\b/.test(raw)) return true;
  const body = raw.replace(/^!\S+\s+\S+\s+\S+\s+/, '').toUpperCase();
  return /^AIRSPACE\b|\bTFR\b|FLIGHT RESTRICTION|\bUAS\b|\bPJE\b|PARACHUTE|AEROBATIC|\bSECURITY\b|\bLASER\b|ROCKET|FIREWORK|SPACE OPERATION|\bBALLOON|\bGLIDER|\bAIR SHOW|\bAIRSHOW/.test(body);
}

/** Is this NOTAM a TFR? */
export function isTfrNotam(text: string): boolean {
  return /\bTFR\b|TEMPORARY FLIGHT RESTRICTION|FLIGHT RESTRICTIONS|\b91\.1(37|38|39|41|43|45)\b|\b99\.7\b/i.test(text);
}

const COORD = /(?<![\d.])(\d{2})(\d{2})(\d{2}(?:\.\d+)?)?([NS])\s?(\d{3})(\d{2})(\d{2}(?:\.\d+)?)?([EW])(?![\d])/g;

/** All coordinates written in the text, e.g. 430205N0753903W or 4302N07539W. */
export function textCoords(text: string): [number, number][] {
  const out: [number, number][] = [];
  for (const m of text.matchAll(COORD)) {
    const lat = (+m[1] + +m[2] / 60 + (m[3] ? +m[3] / 3600 : 0)) * (m[4] === 'S' ? -1 : 1);
    const lon = (+m[5] + +m[6] / 60 + (m[7] ? +m[7] / 3600 : 0)) * (m[8] === 'W' ? -1 : 1);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && +m[2] < 60 && +m[6] < 60) out.push([lat, lon]);
  }
  return out;
}

export function shapeFromText(text: string): Shape | null {
  const pts = textCoords(text);
  if (!pts.length) return null;
  const radius = /(\d+(?:\.\d+)?)\s*NM\s+RADIUS/i.exec(text);
  if (radius) return { c: pts[0], r: +radius[1] };
  if (pts.length === 1) return { c: pts[0], r: 0 };
  return { p: thin(pts) };
}

function thin(pts: [number, number][]): [number, number][] {
  if (pts.length <= MAX_POINTS) return pts;
  const step = pts.length / MAX_POINTS;
  return Array.from({ length: MAX_POINTS }, (_, i) => pts[Math.floor(i * step)]);
}

/** Polygons from a GeoJSON geometry (coordinates are [lon, lat]). Points are left out: those are usually the airport. */
export function shapeFromGeoJson(geometry: unknown): Shape | null {
  const rings: [number, number][][] = [];
  const walk = (g: { type?: string; coordinates?: unknown; geometries?: unknown[] } | null | undefined) => {
    if (!g) return;
    if (g.type === 'GeometryCollection') g.geometries?.forEach((x) => walk(x as typeof g));
    if (g.type === 'Polygon') rings.push(...(g.coordinates as number[][][]).slice(0, 1).map((r) => r.map(([lon, lat]) => [lat, lon] as [number, number])));
    if (g.type === 'MultiPolygon') for (const p of g.coordinates as number[][][][]) rings.push(p[0].map(([lon, lat]) => [lat, lon] as [number, number]));
  };
  walk(geometry as Parameters<typeof walk>[0]);
  const pts = rings.flat().filter(([lat, lon]) => Number.isFinite(lat) && Number.isFinite(lon));
  return pts.length >= 3 ? { p: thin(pts) } : null;
}

/** An airspace shape inside an AIXM message (not the airport or runway), if the FAA included one. */
export function shapeFromAixm(xml: string): Shape | null {
  const airspace = /<aixm:Airspace[\s>][\s\S]*?<\/aixm:Airspace>/.exec(xml)?.[0];
  if (!airspace) return null;
  const circle = /<gml:CircleByCenterPoint[\s\S]*?<gml:pos[^>]*>([^<]+)<\/gml:pos>[\s\S]*?<gml:radius[^>]*uom="([^"]+)"[^>]*>([^<]+)<\/gml:radius>/.exec(airspace);
  if (circle) {
    const [lat, lon] = circle[1].trim().split(/\s+/).map(Number);
    const uom = circle[2].toLowerCase();
    const r = +circle[3] * (uom.includes('nmi') || uom === 'nm' ? 1 : uom === 'km' ? 0.539957 : uom === 'm' ? 0.000539957 : uom.includes('mi') ? 0.868976 : 1);
    if (Number.isFinite(lat) && Number.isFinite(lon)) return { c: [lat, lon], r };
  }
  const nums = (/<gml:posList[^>]*>([^<]+)<\/gml:posList>/.exec(airspace)?.[1] ?? '').trim().split(/\s+/).map(Number);
  const pts: [number, number][] = [];
  for (let i = 0; i + 1 < nums.length; i += 2) if (Number.isFinite(nums[i]) && Number.isFinite(nums[i + 1])) pts.push([nums[i], nums[i + 1]]);
  return pts.length >= 3 ? { p: thin(pts) } : null;
}

// ---- Places given from a navaid ----

/** Where a NOTAM is, from a navaid: `dist` NM on bearing `brg` (null = at the navaid), `r` NM around it. */
export interface NavRef {
  id: string;
  brg: number | null;
  /** The bearing is a VOR radial (magnetic), not a compass direction (true). */
  mag: boolean;
  dist: number;
  r: number;
}

const COMPASS16: Record<string, number> = {
  N: 0, NNE: 22.5, NE: 45, ENE: 67.5, E: 90, ESE: 112.5, SE: 135, SSE: 157.5,
  S: 180, SSW: 202.5, SW: 225, WSW: 247.5, W: 270, WNW: 292.5, NW: 315, NNW: 337.5,
};
/** Words that look like navaid ids but aren't. */
const NOT_NAVAID = new Set(['THE', 'AND', 'FOR', 'SFC', 'AGL', 'MSL', 'UNL', 'RWY', 'TWY', 'APT', 'DLY', 'EXC', 'BLW', 'ABV', 'FL', 'OF', 'NM', 'WI', 'AN', 'ARPT', 'AREA']);
const NAV_WORD = '(?:VORTAC|VOR\\/DME|VOR|TACAN|NDB\\/DME|NDB|DME)';

/** "1.5NM RADIUS OF ACT VOR", "5NM RADIUS OF ACT180010", "PJE 12NM NW VGC": the navaid reference, if any. */
export function navaidRef(text: string): NavRef | null {
  const t = text.toUpperCase().replace(/^!\S+\s+\S+\s+\S+\s+/, ' ');
  const radius = /(\d+(?:\.\d+)?)\s*NM\s+RADIUS/.exec(t);
  const r = radius ? +radius[1] : 0;
  // A radial and distance: ACT180010 = 10 NM out on the ACT 180 radial.
  for (const m of t.matchAll(/\b([A-Z]{2,3})(\d{3})(\d{3})\b/g)) {
    if (NOT_NAVAID.has(m[1]) || +m[2] > 360) continue;
    return { id: m[1], brg: +m[2] % 360, mag: true, dist: +m[3], r };
  }
  // A distance and direction: 12NM NW VGC, 12.2NM NW OF VGC.
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*NM\s+(NNE|ENE|ESE|SSE|SSW|WSW|WNW|NNW|NE|SE|SW|NW|N|E|S|W)\s+(?:OF\s+)?([A-Z]{2,3})\b(?!\d)/g)) {
    if (NOT_NAVAID.has(m[3]) || m[0].includes('RADIUS')) continue;
    return { id: m[3], brg: COMPASS16[m[2]], mag: false, dist: +m[1], r };
  }
  // Right at the navaid: 3NM RADIUS OF ACT VOR.
  const at = new RegExp(`RADIUS\\s+OF\\s+(?:THE\\s+)?([A-Z]{2,3})\\s+${NAV_WORD}\\b`).exec(t);
  if (at && !NOT_NAVAID.has(at[1])) return { id: at[1], brg: null, mag: false, dist: 0, r };
  return null;
}

/**
 * Is this a NOTAM about the navaid itself (NAV keyword: VOR, VORTAC, NDB, DME...)?
 * ILS, localizer and glide slope NOTAMs belong to the airport and are left out.
 */
export function isNavaidNotam(raw: string): boolean {
  const body = raw.toUpperCase().replace(/^!\S+\s+\S+\s+\S+\s+/, '');
  if (!/^NAV\b/.test(body)) return false;
  if (/\b(ILS|LOC|LOCALIZER|LDA|SDF|GS|GP|GLIDESLOPE|GLIDE|MLS|RWY)\b/.test(body)) return false;
  return /\b(VOR|VORTAC|VOR\/DME|TACAN|NDB|NDB\/DME|DME|VOT)\b/.test(body);
}
