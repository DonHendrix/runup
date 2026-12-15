// Airport frequencies for the kneeboard (ATIS, clearance, ground, tower, CTAF, approach).
// aviationweather.gov's airport data has none, so Runup carries a list (src/data/frequencies.json,
// from OurAirports, made by scripts/frequencies-to-json.py). Volunteers keep it, so the sheet
// says to check the Chart Supplement.

/** [label, MHz]: ["TWR", "118.95"] */
export type Freq = [string, string];

export interface FreqData {
  freqs: Record<string, Freq[]>;
  /** Other codes for an airport (T82 → KT82). */
  alias: Record<string, string>;
}

let list: Promise<FreqData | null> | null = null;

/** Loaded the first time it's needed (about 250 KB), then kept. null if it couldn't load. */
export function loadFrequencies(): Promise<FreqData | null> {
  list ??= import('../data/frequencies.json')
    .then((m) => m.default as unknown as FreqData)
    .catch(() => { list = null; return null; });
  return list;
}

/** The airport's frequencies; empty if the list doesn't have it. */
export function airportFreqs(data: FreqData | null, id: string): Freq[] {
  if (!data) return [];
  const up = id.toUpperCase();
  return data.freqs[up] ?? data.freqs[data.alias[up] ?? ''] ?? [];
}
