// Airways in a route: "CWK V17 ACT" means fly V17 from CWK to ACT, so the points along V17
// between them are filled in ("CWK SHEPE BETTI … ACT"), the way a GPS loads an airway.
//
// The airway list (src/data/airways.json, FAA NASR from @squawk/airway-data, made by
// scripts/airways-to-json.py) is about 530 KB, so it's loaded the first time it's needed.
// One name can be used for more than one stretch (V17 in Texas and V17 in Hawaii); the
// stretch that has both the entry and the exit point is used.
//
// A name like V17 only counts as an airway when the points on both sides of it are on that
// airway. So T82 between two points that aren't on a "T82" stays an airport.
import { pointId } from './route';

/** [id, lat, lon] */
export type AirwayPoint = [string, number, number];
/** Airway name → its stretches, each its points in order. */
export type AirwayTable = Record<string, AirwayPoint[][]>;

let table: Promise<AirwayTable> | null = null;

/** Every US airway. Loaded the first time it's needed, then kept. */
export function allAirways(): Promise<AirwayTable> {
  table ??= import('../data/airways.json')
    .then((m) => (m.default as unknown as { airways: AirwayTable }).airways)
    .catch(() => { table = null; return {}; });
  return table;
}

export const airwayCycle = (): Promise<string> =>
  import('../data/airways.json').then((m) => (m.default as unknown as { cycle: string }).cycle);

/** Names that look like an airway (V17, J52, T254, Q120), for warnings when one can't be followed. */
export const looksLikeAirway = (t: string) => /^([VJ]\d{1,4}|[TQ]\d{3,4})$/.test(t);

/** Could this be an airway name at all? (Cheap check before loading the list.) */
export const mightBeAirway = (t: string) => /^[A-Z]{1,5}\d{1,4}[A-Z]?$/.test(t);

/** How a point on an airway goes in Via: its name, or its lat/long if Runup can't look the name up. */
const viaId = ([id, lat, lon]: AirwayPoint) => (/^[A-Z0-9]{2,5}$/.test(id) ? id : pointId({ lat, lon }));

/** The points strictly between `a` and `b` along one stretch of the airway (either direction), or null. */
function between(stretches: AirwayPoint[][] | undefined, a: string, b: string): AirwayPoint[] | null {
  for (const s of stretches ?? []) {
    const i = s.findIndex((p) => p[0] === a);
    const j = s.findIndex((p) => p[0] === b);
    if (i < 0 || j < 0 || i === j) continue;
    return i < j ? s.slice(i + 1, j) : s.slice(j + 1, i).reverse();
  }
  return null;
}

/** Where airway `x` (entered at `a`) meets airway `y`: the meeting point nearest along `x`. */
function junction(x: AirwayPoint[][] | undefined, y: AirwayPoint[][] | undefined, a: string): string | null {
  const onY = new Set((y ?? []).flat().map((p) => p[0]));
  for (const s of x ?? []) {
    const i = s.findIndex((p) => p[0] === a);
    if (i < 0) continue;
    let best: { id: string; d: number } | null = null;
    s.forEach((p, k) => {
      if (k !== i && onY.has(p[0]) && (!best || Math.abs(k - i) < best.d)) best = { id: p[0], d: Math.abs(k - i) };
    });
    if (best) return (best as { id: string }).id;
  }
  return null;
}

export interface Expanded {
  /** The route with each airway replaced by its points. */
  ids: string[];
  /** The airways that were filled in, like "V17 (CWK to ACT, 5 points)". */
  filled: string[];
  /** Airways that couldn't be followed (left out). */
  warnings: string[];
}

/**
 * Fills in the airways in a route (departure first, destination last, as typed or pasted).
 * Anything that isn't an airway between two of its own points is left as it is, except names
 * that look like airways (V17), which are left out with a warning.
 */
export function expandAirways(route: string[], airways: AirwayTable): Expanded {
  const out: string[] = [];
  const filled: string[] = [];
  const warnings: string[] = [];
  for (let k = 0; k < route.length; k++) {
    const t = route[k];
    const prev = out[out.length - 1];
    const next = route[k + 1];
    const isAirway = k > 0 && k < route.length - 1 && !!airways[t];
    if (isAirway && prev && next) {
      // Two airways in a row (CWK V17 V15 …): go to where they meet.
      const exit = airways[next] && k + 1 < route.length - 1 ? junction(airways[t], airways[next], prev) : next;
      const inner = exit ? between(airways[t], prev, exit) : null;
      if (exit && inner) {
        out.push(...inner.map(viaId));
        if (exit !== next) out.push(exit);
        filled.push(`${t} (${prev} to ${exit}, ${inner.length} point${inner.length === 1 ? '' : 's'})`);
        continue;
      }
    }
    if (looksLikeAirway(t) && k > 0 && k < route.length - 1) {
      warnings.push(airways[t]
        ? `${t} left out: ${prev || 'the point before it'} and ${next || 'the point after it'} aren’t both on ${t}, so Runup flies direct there. Check the route.`
        : `${t} left out: it isn’t on the FAA airway list Runup carries, so Runup flies direct there.`);
      continue;
    }
    out.push(t);
  }
  return { ids: out, filled, warnings };
}
