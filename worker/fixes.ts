// Named fixes and waypoints (BLUBL, VPXYZ...) for the Via box, from the list the Worker carries
// (worker/data/fixes.json, FAA NASR via scripts/fixes-to-json.py): aviationweather.gov's fix
// lookup failed. Answers like aviationweather.gov did: [{ id, lat, lon }], one per place
// (a few names are used in more than one place; the app picks the nearest).
import data from './data/fixes.json';

type Row = [string, number, number];

let byId: Map<string, Row[]> | null = null;

function index(): Map<string, Row[]> {
  if (byId) return byId;
  byId = new Map();
  for (const r of (data as unknown as { fixes: Row[] }).fixes) {
    const list = byId.get(r[0]);
    if (list) list.push(r);
    else byId.set(r[0], [r]);
  }
  return byId;
}

/** "BLUBL,ODDEL" → the places with those names. At most 40 names (a route's Via, MAX_VIA). */
export function findFixes(ids: string | null): { id: string; lat: number; lon: number }[] {
  const want = [...new Set(String(ids ?? '').toUpperCase().split(',').map((s) => s.trim()).filter((s) => /^[A-Z]{5}$/.test(s)))].slice(0, 40);
  return want.flatMap((id) => (index().get(id) ?? []).map(([, lat, lon]) => ({ id, lat, lon })));
}

export const fixCycle = (data as unknown as { cycle: string }).cycle;
