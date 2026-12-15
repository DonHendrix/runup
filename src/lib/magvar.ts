// Magnetic variation (also called declination): how far magnetic north is
// from true north at a place. East is positive, west is negative.
//
// To turn a TRUE direction into a MAGNETIC one: magnetic = true − variation.
// ("East is least, West is best": subtract east, add west.)
import geomagnetism from 'geomagnetism';

/** "15E" → 15, "01W" → -1, 3 → 3. */
export function parseMagdec(v: string | number | null | undefined): number | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return v;
  const m = /^(\d+(?:\.\d+)?)\s*([EW])$/i.exec(v.trim());
  if (!m) return null;
  const deg = Number(m[1]);
  return m[2].toUpperCase() === 'W' ? -deg : deg;
}

/** Variation from the World Magnetic Model, for when the airport data doesn't list it. */
export function modelVariation(lat: number, lon: number, date = new Date()): number {
  return geomagnetism.model(date, { allowOutOfBoundsModel: true }).point([lat, lon]).decl;
}

export interface Variation {
  degrees: number; // east positive
  source: 'airport data' | 'World Magnetic Model' | 'unknown';
}

export function variationFor(
  magdec: string | number | null | undefined,
  lat: number | undefined,
  lon: number | undefined,
): Variation {
  const fromAirport = parseMagdec(magdec);
  if (fromAirport !== null) return { degrees: fromAirport, source: 'airport data' };
  if (lat !== undefined && lon !== undefined) return { degrees: modelVariation(lat, lon), source: 'World Magnetic Model' };
  return { degrees: 0, source: 'unknown' };
}

/** 15 → "15°E", -1 → "1°W". */
export function formatVariation(deg: number): string {
  const r = Math.round(Math.abs(deg));
  return r === 0 ? '0°' : `${r}°${deg > 0 ? 'E' : 'W'}`;
}
