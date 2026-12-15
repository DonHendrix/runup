// Alternate airports near the destination: weather when you'd get there,
// a long enough runway, crosswind, and fuel left after flying on to it.
//
//   Weather   the TAF at your arrival + flying time from the destination (±1 h),
//             like the destination: main forecast failing = no good, TEMPO/PROB
//             failing = caution. No TAF = the current METAR, marked "no forecast".
//   Runway    with POH landing tables: the 50 ft landing distance with your margin
//             fits. Without: the longest runway is at least "Shortest runway".
//             Helipads and water runways don't count; turf is marked.
//   Fuel      fuel at the destination minus the leg to the alternate, at cruise.
//             Under your reserve is a caution (the trip itself is checked elsewhere).
import type { Airport, Metar, Taf } from './api';
import type { Category } from './category';
import { zTime } from './decode';
import { distanceNm, courseTrue, type LatLon } from './geo';
import type { Minimums } from './minimums';
import { isGrass, runwayLengthFt, type CheckStatus } from './performance';
import { arrivalWindow, beyondTaf, categoryOf, isTemporary, periodsInWindow, worstCategory } from './tafWindow';
import { checkConditions } from './verdict';

/** Show this many alternates that pass, and this many that don't. */
export const SHOW_PASSING = 5;
export const SHOW_FAILING = 3;

export interface AltCandidate {
  icao: string;
  name?: string;
  pos: LatLon;
  metar?: Metar;
  taf?: Taf;
  airport?: Airport;
  /** Magnetic variation, east positive. */
  variation: number;
}

/** The POH landing check at one airport. null = the aircraft has no landing table. */
export type LandingCheck = (c: AltCandidate) => { status: CheckStatus; text: string } | null;

export interface AltInput {
  destPos: LatLon;
  arriveSec: number;
  nowSec: number;
  minimums: Minimums;
  /** Cruise true airspeed (or 100 kt when there's no plan). */
  speedKt: number;
  /** Fuel at the destination and the cruise burn, from the fuel plan. */
  fuel: { landingGal: number; gph: number } | null;
  landing?: LandingCheck;
}

export interface AltResult {
  icao: string;
  name?: string;
  pos: LatLon;
  distNm: number;
  /** "NW" */
  direction: string;
  etaSec: number;
  category: Category | null;
  longestFt: number | null;
  turf: boolean;
  crosswind: string;
  runway: string;
  fuelLeftGal: number | null;
  status: CheckStatus;
  /** Why it fails or is a caution, worst first. */
  reasons: string[];
  noForecast: boolean;
}

const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass = (deg: number) => POINTS[Math.round(deg / 45) % 8];
const ft = (n: number) => `${Math.round(n).toLocaleString('en-US')} ft`;

/** Runways an airplane can use: not helipads, not water. */
export const usableRunways = (a?: Airport) => (a?.runways ?? []).filter((r) => !/^H/i.test(r.id) && !/^W/i.test((r.surface ?? '').trim()));

export function checkAlternate(c: AltCandidate, i: AltInput): AltResult {
  const dist = distanceNm(i.destPos, c.pos);
  const etaSec = i.arriveSec + (dist / i.speedKt) * 3600;
  const fails: string[] = [];
  const cautions: string[] = [];
  const runways = usableRunways(c.airport);
  const rank = { ok: 0, caution: 1, fail: 2 } as const;
  let xw = { rank: -1, text: 'unknown' };
  const noteXw = (o: { name: string; result: CheckStatus; value: string }) => {
    if (o.name.includes('crosswind') && rank[o.result] > xw.rank) xw = { rank: rank[o.result], text: o.value };
  };

  // Weather when you'd get there.
  const w = arrivalWindow(etaSec);
  let category: Category | null = null;
  let noForecast = false;
  const useTaf = c.taf && !beyondTaf(c.taf, w) ? c.taf : null;
  if (useTaf) {
    const periods = periodsInWindow(useTaf, w);
    category = worstCategory(periods);
    for (const p of periods) {
      const temp = isTemporary(p);
      for (const o of checkConditions(p, i.minimums, runways, c.variation)) {
        noteXw(o);
        const what = `${temp ? 'temporarily ' : ''}${o.name} ${o.value} (${o.limit.replace(/^.*Your /, 'your ')})`;
        if (o.result === 'fail' && !temp) fails.push(what);
        else if (o.result === 'fail' || (o.result === 'caution' && !temp)) cautions.push(what);
      }
    }
  } else if (c.metar) {
    noForecast = true;
    category = categoryOf(c.metar);
    cautions.push(c.taf ? `TAF ends ${zTime(c.taf.validTimeTo)}: current weather only` : 'no TAF: current weather only');
    for (const o of checkConditions(c.metar, i.minimums, runways, c.variation)) {
      noteXw(o);
      const what = `${o.name} ${o.value} now (${o.limit.replace(/^.*Your /, 'your ')})`;
      if (o.result === 'fail') fails.push(what);
      else if (o.result === 'caution') cautions.push(what);
    }
  } else {
    noForecast = true;
    fails.push('no weather report');
  }

  // Runway.
  const lengths = runways.map((r) => runwayLengthFt(r.dimension)).filter((n): n is number => n !== null);
  const longestFt = lengths.length ? Math.max(...lengths) : null;
  const longest = runways.find((r) => runwayLengthFt(r.dimension) === longestFt);
  const turf = longest ? isGrass(longest.surface) : false;
  let runway: string;
  const poh = runways.length ? i.landing?.(c) ?? null : null;
  if (!runways.length) {
    runway = 'no runway data';
    fails.push('no runway data');
  } else if (poh) {
    runway = poh.text;
    if (poh.status !== 'ok') fails.push(poh.text);
  } else if (longestFt === null) {
    runway = 'length unknown';
    fails.push('runway length unknown');
  } else {
    runway = `${ft(longestFt)}${turf ? ' turf' : ''}`;
    if (longestFt < i.minimums.shortestRunwayFt) fails.push(`longest runway ${ft(longestFt)} (your shortest ${ft(i.minimums.shortestRunwayFt)})`);
  }
  if (turf) cautions.push('longest runway is turf');

  // Fuel after flying on to it.
  let fuelLeftGal: number | null = null;
  if (i.fuel) {
    fuelLeftGal = i.fuel.landingGal - (dist / i.speedKt) * i.fuel.gph;
    const reserveGal = (i.minimums.fuelReserveMin / 60) * i.fuel.gph;
    if (fuelLeftGal < reserveGal) cautions.push(`fuel left ${fuelLeftGal.toFixed(1)} gal, under your ${i.minimums.fuelReserveMin} min reserve (${reserveGal.toFixed(1)} gal)`);
  }

  return {
    icao: c.icao, name: c.name ?? c.metar?.name ?? c.airport?.name, pos: c.pos,
    distNm: Math.round(dist), direction: compass(courseTrue(i.destPos, c.pos)), etaSec,
    category, longestFt, turf, crosswind: xw.text, runway, fuelLeftGal,
    status: fails.length ? 'fail' : cautions.length ? 'caution' : 'ok',
    reasons: [...new Set([...fails, ...cautions])],
    noForecast,
  };
}

/** Every candidate checked: the ones that pass (no caution first, then closest), and the closest that don't. */
export function findAlternates(cands: AltCandidate[], i: AltInput): { passing: AltResult[]; failing: AltResult[] } {
  const all = cands.map((c) => checkAlternate(c, i)).sort((a, b) => a.distNm - b.distNm);
  return {
    passing: all.filter((r) => r.status !== 'fail').sort((a, b) => Number(a.status === 'caution') - Number(b.status === 'caution') || a.distNm - b.distNm).slice(0, SHOW_PASSING),
    failing: all.filter((r) => r.status === 'fail').slice(0, SHOW_FAILING),
  };
}

/** For the AI summary and saved briefings. */
export function alternateLines(dest: string, nm: number, r: { passing: AltResult[]; failing: AltResult[] }): string[] {
  if (!r.passing.length) return [`Alternates: none within ${nm} NM of ${dest} meet the pilot's minimums.`];
  return r.passing.map((a) => `Alternate ${a.icao}${a.name ? ` (${a.name})` : ''}: ${a.distNm} NM ${a.direction} of ${dest}, ${a.category ?? 'unknown'} about ${zTime(a.etaSec)}${a.noForecast ? ' (no TAF)' : ''}, runway ${a.runway}, crosswind ${a.crosswind}${a.fuelLeftGal !== null ? `, ${a.fuelLeftGal.toFixed(1)} gal left` : ''}${a.status === 'caution' ? `; caution: ${a.reasons.join(', ')}` : ''}`);
}
