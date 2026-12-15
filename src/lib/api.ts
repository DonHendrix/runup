// Talks to the aviationweather.gov Data API (https://aviationweather.gov/data/api/).
//
// The app's page can't call aviationweather.gov directly (CORS), so requests go
// to /api/data/..., which the desktop app fetches for it (src/desktop/localApi.ts).

// ---- The shapes of the data the API sends back (only the fields we use) ----

export interface CloudLayer {
  cover: string; // FEW, SCT, BKN, OVC, OVX (sky obscured), SKC, CLR, NSC...
  base: number | null; // feet above ground
}

export interface Metar {
  icaoId: string;
  name?: string;
  lat?: number;
  lon?: number;
  elev?: number | null; // field elevation, see ELEVATION_UNITS below
  obsTime: number; // seconds since 1970 (UTC)
  rawOb: string;
  wdir: number | 'VRB' | null; // degrees true
  wspd: number | null; // knots
  wgst: number | null; // knots
  visib: number | string | null; // statute miles; "10+" means 10 or more
  altim: number | null; // hectopascals
  temp: number | null; // °C
  dewp: number | null; // °C
  wxString: string | null; // e.g. "-RA BR"
  clouds: CloudLayer[];
  vertVis?: number | null; // feet, when the sky is obscured
}

export interface TafPeriod {
  timeFrom: number; // seconds since 1970
  timeTo: number;
  fcstChange: string | null; // null (first period), FM, BECMG, TEMPO, PROB
  probability: number | null;
  wdir: number | 'VRB' | null;
  wspd: number | null;
  wgst: number | null;
  visib: number | string | null;
  wxString: string | null;
  clouds: CloudLayer[];
  vertVis?: number | null;
}

export interface Taf {
  icaoId: string;
  rawTAF: string;
  issueTime: string;
  validTimeFrom: number;
  validTimeTo: number;
  lat?: number;
  lon?: number;
  fcsts: TafPeriod[];
}

export interface Runway {
  id: string; // e.g. "16/34" or "02L/20R", or "H1" for a helipad
  alignment?: number | string | null; // exact heading of the first end, if given
  dimension?: string; // length x width in feet, e.g. "7002x150"
  surface?: string; // e.g. "A" asphalt, "C" concrete, "T" turf
}

export interface Airport {
  icaoId: string;
  name?: string;
  lat?: number;
  lon?: number;
  elev?: number | null;
  magdec?: string | number | null; // magnetic variation, e.g. "01W" or "15E"
  runways?: Runway[];
}

// The API doesn't label its elevation units. We believe they're meters.
// If elevations look wrong (Denver, KDEN, should be about 5,430 ft), change this to 'feet'.
export const ELEVATION_UNITS: 'meters' | 'feet' = 'meters';

/** Field elevation in feet, from the METAR or the airport data. */
export function fieldElevationFt(s: StationData): number | null {
  const raw = s.metar?.elev ?? s.airport?.elev;
  if (raw === null || raw === undefined) return null;
  return ELEVATION_UNITS === 'meters' ? raw * 3.28084 : raw;
}

/** Where the airport is, from the METAR or the airport data. */
export function position(s: StationData): { lat: number; lon: number } | null {
  const lat = s.metar?.lat ?? s.airport?.lat;
  const lon = s.metar?.lon ?? s.airport?.lon;
  return lat !== undefined && lon !== undefined ? { lat, lon } : null;
}

// ---- Fetching ----

async function getJson<T>(path: string): Promise<T[]> {
  const res = await fetch(`/api/data/${path}`);
  // The API answers "204 No Content" when it has nothing for those airports.
  if (res.status === 204) return [];
  if (!res.ok) throw new Error(`Weather service replied ${res.status} ${res.statusText}`);
  const text = await res.text();
  if (!text.trim()) return [];
  const data = JSON.parse(text);
  return Array.isArray(data) ? data : [];
}

export interface StationData {
  metar?: Metar;
  taf?: Taf;
  airport?: Airport;
}

/** Fetches METAR, TAF and runway info for each airport (one request of each kind). */
export async function fetchWeather(ids: string[]): Promise<Record<string, StationData>> {
  const list = ids.join(',');
  const [metars, tafs, airports] = await Promise.all([
    getJson<Metar>(`metar?ids=${list}&format=json`),
    getJson<Taf>(`taf?ids=${list}&format=json`),
    // Runways are only needed for crosswind, so a failure here is not fatal.
    getJson<Airport>(`airport?ids=${list}&format=json`).catch(() => [] as Airport[]),
  ]);

  const result: Record<string, StationData> = {};
  for (const id of ids) {
    result[id] = {
      // If more than one report comes back, keep the newest.
      metar: metars.filter((m) => m.icaoId === id).sort((a, b) => b.obsTime - a.obsTime)[0],
      taf: tafs.find((t) => t.icaoId === id),
      airport: airports.find((a) => a.icaoId === id),
    };
  }
  return result;
}

const boxParam = (box: { minLat: number; minLon: number; maxLat: number; maxLon: number }) =>
  [box.minLat, box.minLon, box.maxLat, box.maxLon].map((n) => n.toFixed(3)).join(',');

/** Every TAF inside a latitude/longitude box (to borrow a nearby forecast). */
export function fetchTafsInBox(box: { minLat: number; minLon: number; maxLat: number; maxLon: number }): Promise<Taf[]> {
  return getJson<Taf>(`taf?bbox=${boxParam(box)}&format=json`);
}

/** Every METAR inside a latitude/longitude box (for the map's nearby weather). */
export function fetchMetarsInBox(box: { minLat: number; minLon: number; maxLat: number; maxLon: number }): Promise<Metar[]> {
  return getJson<Metar>(`metar?bbox=${boxParam(box)}&format=json`);
}
