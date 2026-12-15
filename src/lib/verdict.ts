// Compares the weather to your minimums and decides GO / CAUTION / NO-GO.
//
//   NO-GO    a current METAR value is past one of your minimums (when your time
//            is within the hour), or the main TAF forecast fails at your
//            departure or arrival time
//   CAUTION  nothing fails, but a value is within 10% of a limit, a TEMPO or
//            PROB part of the TAF fails at your time, or it's getting worse
//   GO       everything passes
//
// Without times (no `window`), the TAF for the next 3 hours is checked and any
// failure there is only a CAUTION (the original rule).
import type { Metar, Runway, Taf, TafPeriod } from './api';
import { runwayWinds } from './crosswind';
import { ceilingFt, parseVisibility, tafPeriodTitle, zTime } from './decode';
import { CAUTION_BUFFER, type Minimums } from './minimums';
import { beyondTaf, completeTafPeriods, isTemporary, metarDecides, NEARBY_TAF_NM, periodsInWindow, worseningTrend, type TimeWindow } from './tafWindow';

export { completeTafPeriods };

/** INCOMPLETE = nothing wrong found, but the PAVE / IMSAFE checklist isn't finished. */
export type Level = 'GO' | 'CAUTION' | 'NO-GO' | 'INCOMPLETE';

export interface Finding {
  level: 'fail' | 'caution';
  title: string; // "KMSY ceiling 2,500 ft"
  detail: string; // "Your minimum is 3,000 ft"
}

export interface Verdict {
  level: Level;
  findings: Finding[];
  passed: number; // how many checks passed cleanly
  checked: number; // how many checks ran
}

/** How far ahead to look in the TAF. */
export const TAF_LOOKAHEAD_HOURS = 3;

const fmt = (n: number) => n.toLocaleString('en-US', { maximumFractionDigits: 1 });

// ---------- One check ----------

type Result = 'ok' | 'caution' | 'fail';

/** For minimums where higher is better (ceiling, visibility). */
function atLeast(value: number, min: number): Result {
  if (value < min) return 'fail';
  if (value < min * (1 + CAUTION_BUFFER)) return 'caution';
  return 'ok';
}

/** For limits where lower is better (crosswind, gusts). */
function atMost(value: number, max: number): Result {
  if (value > max) return 'fail';
  if (value > max * (1 - CAUTION_BUFFER)) return 'caution';
  return 'ok';
}

interface Conditions {
  wdir: Metar['wdir'];
  wspd: number | null;
  wgst: number | null;
  visib: Metar['visib'];
  clouds: Metar['clouds'];
  vertVis?: number | null;
}

interface CheckOutcome {
  name: string;
  result: Result;
  value: string;
  limit: string;
}

/** Runs the four checks against one set of conditions. */
export function checkConditions(c: Conditions, mins: Minimums, runways: Runway[] | undefined, variation = 0): CheckOutcome[] {
  const out: CheckOutcome[] = [];

  const ceil = ceilingFt(c.clouds ?? [], c.vertVis);
  out.push({
    name: 'ceiling',
    result: ceil === null ? 'ok' : atLeast(ceil, mins.ceilingFt),
    value: ceil === null ? 'none' : `${fmt(ceil)} ft`,
    limit: `Your minimum is ${fmt(mins.ceilingFt)} ft`,
  });

  const vis = parseVisibility(c.visib);
  out.push({
    name: 'visibility',
    result: vis === null ? 'caution' : atLeast(vis, mins.visibilitySm),
    value: vis === null ? 'not reported' : `${fmt(vis)} SM`,
    limit: `Your minimum is ${fmt(mins.visibilitySm)} SM`,
  });

  // Crosswind on the best runway (the one most into the wind), using gusts when gusting.
  const xw = runwayWinds(c.wdir, c.wspd, c.wgst, runways, variation);
  out.push({
    name: xw.best ? `runway ${xw.best.runway} crosswind` : 'crosswind',
    result: xw.crosswind === null ? 'caution' : atMost(xw.crosswind, mins.maxCrosswindKt),
    value: xw.crosswind === null ? 'unknown' : `${xw.crosswind} kt${xw.best?.gustCrosswind != null ? ' (gusts)' : ''}`,
    limit: xw.crosswind === null ? xw.note : `${xw.note}. Your max is ${mins.maxCrosswindKt} kt`,
  });

  out.push({
    name: 'gusts',
    result: c.wgst ? atMost(c.wgst, mins.maxGustKt) : 'ok',
    value: c.wgst ? `${c.wgst} kt` : 'none',
    limit: `Your max is ${mins.maxGustKt} kt`,
  });

  return out;
}

// ---------- TAF ----------

/** TAF periods that overlap the next few hours. */
export function upcomingPeriods(taf: Taf, nowSec: number): TafPeriod[] {
  const end = nowSec + TAF_LOOKAHEAD_HOURS * 3600;
  return completeTafPeriods(taf.fcsts ?? []).filter((p) => p.timeFrom < end && p.timeTo > nowSec);
}

// ---------- Whole briefing ----------

export interface StationInput {
  icao: string;
  metar?: Metar;
  taf?: Taf;
  runways?: Runway[];
  variation?: number; // magnetic variation, east positive
  /** Your departure or arrival time. Without it, the next 3 hours are checked. */
  window?: TimeWindow;
  /** The TAF is another airport's (this one has none). */
  tafFrom?: { icao: string; distNm: number };
}

/** Checks from outside the weather (like weight & balance) to include in the verdict. */
export interface ExtraChecks {
  checked: number;
  passed: number;
  findings: Finding[];
}

export function briefingVerdict(stations: StationInput[], mins: Minimums, nowSec: number, extra?: ExtraChecks): Verdict {
  const findings: Finding[] = [...(extra?.findings ?? [])];
  let passed = extra?.passed ?? 0;
  let checked = extra?.checked ?? 0;

  for (const s of stations) {
    const r = checkStation(s, mins, nowSec);
    findings.push(...r.findings);
    checked += r.checked;
    passed += r.passed;
  }

  const level: Level = findings.some((f) => f.level === 'fail')
    ? 'NO-GO'
    : findings.length
      ? 'CAUTION'
      : 'GO';

  // Show failures first.
  findings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'fail' ? -1 : 1));
  return { level, findings, passed, checked };
}

/** One airport's weather findings. */
export function checkStation(s: StationInput, mins: Minimums, nowSec: number): ExtraChecks {
  const findings: Finding[] = [];
  let checked = 0;
  let passed = 0;
  const w = s.window;
  const metarCounts = !w || metarDecides(w, nowSec);
  const yourTime = w ? `you ${w.label === 'departure' ? 'leave' : 'arrive'} about ${zTime(w.at)}` : '';

  // Current conditions (METAR): failures are NO-GO, near-limits are CAUTION.
  // When your time is over an hour away, it's information: a failure is only a CAUTION.
  if (!s.metar) {
    findings.push(metarCounts
      ? { level: 'fail', title: `${s.icao}: no current METAR`, detail: 'Weather can’t be checked against your minimums' }
      : { level: 'caution', title: `${s.icao}: no current METAR`, detail: `Only the forecast is known; ${yourTime}` });
  } else {
    for (const o of checkConditions(s.metar, mins, s.runways, s.variation)) {
      checked++;
      if (o.result === 'ok') passed++;
      else if (metarCounts) findings.push({ level: o.result, title: `${s.icao} ${o.name} ${o.value}`, detail: o.limit });
      else if (o.result === 'fail') findings.push({ level: 'caution', title: `${s.icao} now: ${o.name} ${o.value}`, detail: `${o.limit}. That’s now; ${yourTime}, so the forecast for then decides` });
      else passed++; // near a limit now, but the forecast decides
    }
  }

  if (!w) {
    // Forecast (TAF): any failing value soon is a CAUTION.
    if (s.taf) {
      for (const p of upcomingPeriods(s.taf, nowSec)) {
        for (const o of checkConditions(p, mins, s.runways, s.variation)) {
          if (o.result === 'fail') {
            findings.push({
              level: 'caution',
              title: `${s.icao} forecast ${o.name} ${o.value}`,
              detail: `${tafPeriodTitle(p)}. ${o.limit}`,
            });
          }
        }
      }
    }
    return { findings, checked, passed };
  }

  // Forecast for your time.
  if (!s.taf) {
    if (!metarCounts) findings.push({ level: 'caution', title: `${s.icao}: no forecast for your ${w.label}`, detail: `No TAF here or within ${NEARBY_TAF_NM} NM; ${yourTime}` });
    return { findings, checked, passed };
  }
  const whose = s.tafFrom ? ` (${s.tafFrom.icao} TAF, ${s.tafFrom.distNm} NM away)` : '';
  if (beyondTaf(s.taf, w)) {
    findings.push({ level: 'caution', title: `${s.icao}: forecast doesn’t reach your ${w.label} yet`, detail: `The TAF${whose} ends ${zTime(s.taf.validTimeTo)}; ${yourTime}` });
  }
  const periods = periodsInWindow(s.taf, w);
  // The same problem in two parts of the TAF shows once, at its worst.
  const byTitle = new Map<string, Finding>();
  for (const p of periods) {
    const temp = isTemporary(p);
    for (const o of checkConditions(p, mins, s.runways, s.variation)) {
      checked++;
      let level: Finding['level'] | null = null;
      if (o.result === 'fail') level = temp ? 'caution' : 'fail';
      else if (o.result === 'caution' && !temp && !metarCounts) level = 'caution';
      if (!level) { passed++; continue; }
      const title = `${s.icao} forecast at ${w.label}: ${o.name} ${o.value}`;
      const old = byTitle.get(title);
      if (old && (old.level === 'fail' || level === 'caution')) continue;
      byTitle.set(title, { level, title, detail: `${tafPeriodTitle(p)}${whose}; ${yourTime}. ${o.limit}` });
    }
  }
  findings.push(...byTitle.values());

  if (w.label === 'arrival' && s.metar) {
    const tr = worseningTrend(s.metar, periods, nowSec);
    if (tr) findings.push({ level: 'caution', title: `${s.icao} getting worse before you land`, detail: `${tr.now} now → ${tr.then} by ${zTime(tr.bySec)} (${tafPeriodTitle(tr.period)}${whose})` });
  }
  return { findings, checked, passed };
}

// ---------- Adding the checklists ----------

/** What the PAVE / IMSAFE checklist adds to the banner (see checklist.ts). */
export interface ChecklistInput {
  findings: Finding[];
  /** "Checklist incomplete" / "redo IMSAFE" */
  pending: Finding[];
  checked: number;
  passed: number;
}

/**
 * Folds the checklist into a briefing verdict.
 * An unfinished checklist turns GO into INCOMPLETE; a real CAUTION or NO-GO stays, with a note added.
 */
export function withChecklist(v: Verdict, c: ChecklistInput): Verdict {
  const findings = [...v.findings, ...c.findings];
  let level: Level = findings.some((f) => f.level === 'fail') ? 'NO-GO' : findings.length ? 'CAUTION' : 'GO';
  if (c.pending.length) {
    findings.push(...c.pending);
    if (level === 'GO') level = 'INCOMPLETE';
  }
  findings.sort((a, b) => (a.level === b.level ? 0 : a.level === 'fail' ? -1 : 1));
  return { level, findings, checked: v.checked + c.checked, passed: v.passed + c.passed };
}
