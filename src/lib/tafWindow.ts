// The forecast for your own departure and arrival times, and whether it gets worse.
//
//   Departure window: your departure time to 1 hour after.
//   Arrival window:   1 hour before your arrival time to 1 hour after.
//
// Within the next hour the current METAR decides. Further ahead, the TAF for
// your time decides and the METAR is just information (see verdict.ts).
import type { Metar, Taf, TafPeriod } from './api';
import { flightCategory, type Category } from './category';
import { ceilingFt, describeTafPeriod, parseVisibility, tafPeriodTitle, zTime } from './decode';
import { distanceNm, type LatLon } from './geo';

const HOUR = 3600;

/** The current METAR decides when your time is less than this far away. */
export const METAR_DECIDES_SEC = HOUR;
/** Slack around your arrival time, in case you're early or late. */
export const ARRIVAL_SLACK_SEC = HOUR;
/** How long after departure the departure forecast is checked. */
export const DEPARTURE_WINDOW_SEC = HOUR;
/** Use another airport's TAF when yours has none, if it's this close. */
export const NEARBY_TAF_NM = 25;
/** Arrival estimate when there's no fuel plan. */
export const DEFAULT_SPEED_KT = 100;

export interface TimeWindow {
  label: 'departure' | 'arrival';
  /** Your planned time. */
  at: number;
  from: number;
  to: number;
}

export const departureWindow = (departSec: number): TimeWindow => ({ label: 'departure', at: departSec, from: departSec, to: departSec + DEPARTURE_WINDOW_SEC });
export const arrivalWindow = (arriveSec: number): TimeWindow => ({ label: 'arrival', at: arriveSec, from: arriveSec - ARRIVAL_SLACK_SEC, to: arriveSec + ARRIVAL_SLACK_SEC });

/** True when the window is close enough that the current METAR still decides. */
export const metarDecides = (w: TimeWindow, nowSec: number) => w.at - nowSec < METAR_DECIDES_SEC;

/** Arrival time from the fuel plan, or the straight line at 100 kt. */
export function estimateArrival(departSec: number, distNm: number, planArriveSec?: number | null): { arriveSec: number; estimated: boolean } {
  if (planArriveSec) return { arriveSec: planArriveSec, estimated: false };
  return { arriveSec: departSec + (distNm / DEFAULT_SPEED_KT) * HOUR, estimated: true };
}

/**
 * TEMPO, PROB and BECMG groups only list what changes. This fills in the
 * missing parts from the period before, so every period is complete.
 */
export function completeTafPeriods(fcsts: TafPeriod[]): TafPeriod[] {
  let base: TafPeriod | null = null;
  return fcsts.map((p) => {
    const filled: TafPeriod = base
      ? {
          ...p,
          wdir: p.wspd === null ? base.wdir : p.wdir,
          wspd: p.wspd ?? base.wspd,
          wgst: p.wspd === null ? base.wgst : p.wgst,
          visib: p.visib ?? base.visib,
          clouds: p.clouds?.length || p.vertVis ? p.clouds ?? [] : base.clouds,
          vertVis: p.clouds?.length || p.vertVis ? p.vertVis : base.vertVis,
        }
      : p;
    // TEMPO and PROB are temporary; FM and BECMG change the ongoing weather.
    if (p.fcstChange !== 'TEMPO' && p.fcstChange !== 'PROB') base = filled;
    return filled;
  });
}

/** TEMPO and PROB: might happen for a while. Everything else is the main forecast. */
export const isTemporary = (p: TafPeriod) => p.fcstChange === 'TEMPO' || p.fcstChange === 'PROB';

/** The TAF periods that overlap a window. */
export function periodsInWindow(taf: Taf, w: TimeWindow): TafPeriod[] {
  return completeTafPeriods(taf.fcsts ?? []).filter((p) => p.timeFrom < w.to && p.timeTo > w.from);
}

/** True when your time is after the end of the TAF. */
export const beyondTaf = (taf: Taf, w: TimeWindow) => w.at >= taf.validTimeTo;

const ORDER: Category[] = ['VFR', 'MVFR', 'IFR', 'LIFR'];
export const worseCategory = (a: Category, b: Category) => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);
export const isWorse = (a: Category, than: Category) => ORDER.indexOf(a) > ORDER.indexOf(than);

export const categoryOf = (c: { clouds: Metar['clouds']; vertVis?: number | null; visib: Metar['visib'] }): Category =>
  flightCategory(ceilingFt(c.clouds ?? [], c.vertVis), parseVisibility(c.visib));

/** The worst flight category in a list of periods (null when there are none). */
export function worstCategory(periods: TafPeriod[]): Category | null {
  return periods.reduce<Category | null>((w, p) => (w ? worseCategory(w, categoryOf(p)) : categoryOf(p)), null);
}

export interface Trend {
  now: Category;
  then: Category;
  /** When it first gets that bad. */
  bySec: number;
  period: TafPeriod;
}

/** Getting worse: the arrival window's worst category is worse than the METAR now. null = not worse. */
export function worseningTrend(metar: Metar, periods: TafPeriod[], nowSec: number): Trend | null {
  const now = categoryOf(metar);
  const then = worstCategory(periods);
  if (!then || !isWorse(then, now)) return null;
  const first = periods.find((p) => categoryOf(p) === then)!;
  return { now, then, bySec: Math.max(first.timeFrom, nowSec), period: first };
}

export interface NearbyTaf {
  taf: Taf;
  icao: string;
  distNm: number;
}

/** The closest TAF within NEARBY_TAF_NM. positions: where each airport is (from METARs), used when the TAF has none. */
export function nearestTaf(pos: LatLon, tafs: Taf[], positions: Record<string, LatLon>, exclude: string, maxNm = NEARBY_TAF_NM): NearbyTaf | null {
  let best: NearbyTaf | null = null;
  for (const t of tafs) {
    if (t.icaoId === exclude) continue;
    const p = t.lat !== undefined && t.lon !== undefined ? { lat: t.lat, lon: t.lon } : positions[t.icaoId];
    if (!p) continue;
    const d = distanceNm(pos, p);
    if (d <= maxNm && (!best || d < best.distNm)) best = { taf: t, icao: t.icaoId, distNm: Math.round(d) };
  }
  return best;
}

// ---------- What the "Weather for your trip" card shows ----------

export interface TripRow {
  icao: string;
  label: 'departure' | 'arrival';
  at: number;
  /** Worst category in the window (the METAR's when there's no forecast). */
  category: Category | null;
  /** "Becoming 15–17Z: wind 200° at 15 kt, …" for each forecast part in the window. */
  lines: { text: string; temporary: boolean; category: Category }[];
  trend: string | null;
  notes: string[];
}

export function tripRow(s: { icao: string; metar?: Metar; taf?: Taf; tafFrom?: { icao: string; distNm: number }; window: TimeWindow }, nowSec: number): TripRow {
  const w = s.window;
  const notes: string[] = [];
  if (s.tafFrom) notes.push(`${s.icao} has no TAF; using ${s.tafFrom.icao}’s, ${s.tafFrom.distNm} NM away.`);
  if (!metarDecides(w, nowSec) && s.metar) notes.push(`The current METAR (${categoryOf(s.metar)}) is shown for information; the forecast for ${zTime(w.at)} decides.`);
  if (!s.taf) {
    notes.push(metarDecides(w, nowSec) ? 'No TAF; the current METAR is used.' : `No TAF here or within ${NEARBY_TAF_NM} NM, so there’s no forecast for your ${w.label}.`);
    return { icao: s.icao, label: w.label, at: w.at, category: s.metar ? categoryOf(s.metar) : null, lines: [], trend: null, notes };
  }
  if (beyondTaf(s.taf, w)) notes.push(`The TAF ends ${zTime(s.taf.validTimeTo)}, before your ${w.label}.`);
  const periods = periodsInWindow(s.taf, w);
  const tr = w.label === 'arrival' && s.metar ? worseningTrend(s.metar, periods, nowSec) : null;
  return {
    icao: s.icao, label: w.label, at: w.at,
    category: worstCategory(periods) ?? (s.metar ? categoryOf(s.metar) : null),
    lines: periods.map((p) => ({ text: `${tafPeriodTitle(p)}: ${describeTafPeriod(p)}`, temporary: isTemporary(p), category: categoryOf(p) })),
    trend: tr ? `Getting worse: ${tr.now} now → ${tr.then} by ${zTime(tr.bySec)}` : null,
    notes,
  };
}

/** The card as plain lines, for the AI summary and saved briefings. */
export function tripLines(rows: TripRow[], estimated: boolean): string[] {
  const out: string[] = [];
  for (const r of rows) {
    out.push(`${r.icao} at ${r.label} ${zTime(r.at)}${r.label === 'arrival' && estimated ? ' (estimated at 100 kt)' : ''}: ${r.category ?? 'unknown'}${r.lines.length ? `. ${r.lines.map((l) => l.text).join('; ')}` : ''}`);
    if (r.trend) out.push(`${r.icao}: ${r.trend}`);
    for (const n of r.notes) out.push(`${r.icao}: ${n}`);
  }
  return out;
}
