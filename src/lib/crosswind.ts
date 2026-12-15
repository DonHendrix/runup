// Runway winds: headwind/tailwind and crosswind for every runway.
//
// The math, for one runway:
//   angle     = wind direction − runway heading   (both MAGNETIC)
//   headwind  = wind speed × cos(angle)           (negative = tailwind)
//   crosswind = wind speed × sin(angle)           (positive = from the right)
//
// METAR winds are TRUE, runway numbers are MAGNETIC, so the wind is converted
// to magnetic first: magnetic = true − variation (east positive).
import type { Metar, Runway } from './api';

const RAD = Math.PI / 180;

/** Turns any angle into the range −180..180. */
export const normalize = (deg: number) => ((((deg + 180) % 360) + 360) % 360) - 180;

/** Turns any angle into the range 0..359. */
const compass = (deg: number) => ((deg % 360) + 360) % 360;

export interface RunwayEnd {
  name: string; // "16", "02L"
  heading: number; // degrees MAGNETIC
}

/**
 * "16/34" → two ends. Helipads ("H1") and unnumbered strips are skipped.
 *
 * The airport data's `alignment` is an exact heading, but it doesn't say
 * whether it's true or magnetic. The runway number is always magnetic
 * (runway 16 ≈ 160° magnetic), so we try both readings and keep whichever
 * agrees better with the number. Where variation is small, both agree.
 */
export function runwayEnds(runways: Runway[], variation = 0): RunwayEnd[] {
  const ends: RunwayEnd[] = [];
  for (const r of runways) {
    const names = r.id.split('/').map((s) => s.trim());
    const first = parseInt(names[0], 10);
    if (Number.isNaN(first) || first < 1 || first > 36) continue;

    let heading = first * 10; // fallback: runway number × 10
    const a = r.alignment === null || r.alignment === undefined || r.alignment === '' ? NaN : Number(r.alignment);
    if (Number.isFinite(a)) {
      const asMagnetic = a;
      const asTrue = a - variation; // converted to magnetic
      const diffMag = Math.abs(normalize(asMagnetic - first * 10));
      const diffTrue = Math.abs(normalize(asTrue - first * 10));
      heading = diffTrue <= diffMag ? asTrue : asMagnetic;
    }

    names.forEach((name, i) => {
      const num = parseInt(name, 10);
      if (Number.isNaN(num) || num < 1 || num > 36) return;
      ends.push({ name, heading: compass(heading + i * 180) });
    });
  }
  return ends;
}

export interface WindOnRunway {
  runway: string;
  heading: number; // magnetic
  angle: number; // wind minus runway, −180..180
  headwind: number; // negative = tailwind
  crosswind: number; // always positive
  from: 'left' | 'right' | 'none';
  gustHeadwind: number | null;
  gustCrosswind: number | null;
}

/** Splits one wind into parts for one runway. Directions in degrees magnetic. */
export function windOnRunway(windDirMag: number, speed: number, gust: number | null, end: RunwayEnd): WindOnRunway {
  const angle = normalize(windDirMag - end.heading);
  const cos = Math.cos(angle * RAD);
  const sin = Math.sin(angle * RAD);
  const cross = Math.abs(speed * sin);
  return {
    runway: end.name,
    heading: end.heading,
    angle,
    headwind: speed * cos,
    crosswind: cross,
    from: cross < 0.5 ? 'none' : angle > 0 ? 'right' : 'left',
    gustHeadwind: gust ? gust * cos : null,
    gustCrosswind: gust ? Math.abs(gust * sin) : null,
  };
}

export interface RunwayWinds {
  /** Every runway end, most headwind first. */
  rows: WindOnRunway[];
  best?: WindOnRunway;
  windMag: number | null; // the wind direction converted to magnetic
  /** Crosswind used for the minimums check (gust value when gusting), or null if unknown. */
  crosswind: number | null;
  note: string;
}

/** Works out the wind on every runway and picks the one most into the wind. */
export function runwayWinds(
  wdir: Metar['wdir'],
  wspd: number | null,
  wgst: number | null,
  runways: Runway[] | undefined,
  variation = 0,
): RunwayWinds {
  const none = { rows: [], windMag: null };
  if (wspd === null) return { ...none, crosswind: null, note: 'Wind not reported' };
  const worst = Math.max(wspd, wgst ?? 0);
  if (worst === 0) return { ...none, crosswind: 0, note: 'Calm wind' };
  if (wdir === 'VRB' || wdir === null) {
    // No direction, so assume the worst: straight across.
    return { ...none, crosswind: worst, note: `Variable wind, assumed fully across: ${worst} kt` };
  }

  const windMag = compass(wdir - variation);
  const ends = runwayEnds(runways ?? [], variation);
  if (!ends.length) return { rows: [], windMag, crosswind: null, note: 'No runway data to check crosswind' };

  const rows = ends.map((e) => windOnRunway(windMag, wspd, wgst, e)).sort((a, b) => b.headwind - a.headwind);
  const best = rows[0];
  const crosswind = Math.round(best.gustCrosswind ?? best.crosswind);
  const side = best.from === 'none' ? '' : ` from the ${best.from}`;
  return {
    rows,
    best,
    windMag,
    crosswind,
    note: `Runway ${best.runway}: ${crosswind} kt${side}${best.gustCrosswind !== null ? ' (gusts)' : ''}`,
  };
}
