// Aircraft performance from POH tables.
//
// A POH table is a grid: pressure altitude down the side, temperature across
// the top, sometimes one grid per weight. To read it for today's conditions
// we interpolate (blend in a straight line) between the nearest rows, columns
// and weights. We never go beyond the top of the table. Below the bottom
// (colder, lower, lighter) we use the table's edge, which is conservative
// because the airplane does better there than the edge value says.
//
// Then, in this order:
//   1. Wind:   headwind decreases, tailwind increases (POH % per knot)
//   2. Grass:  adds a % of the ground roll to both distances
//   3. Other POH corrections you entered
//   4. Your personal safety margin
import type { Runway } from './api';
import { runwayEnds, windOnRunway } from './crosswind';

export type PerfKind = 'toRoll' | 'to50' | 'ldgRoll' | 'ldg50' | 'climb';

export const PERF_KINDS: PerfKind[] = ['toRoll', 'to50', 'ldgRoll', 'ldg50', 'climb'];
export const PERF_LABEL: Record<PerfKind, string> = {
  toRoll: 'Takeoff ground roll',
  to50: 'Takeoff · 50 ft',
  ldgRoll: 'Landing ground roll',
  ldg50: 'Landing · 50 ft',
  climb: 'Climb',
};
export const PERF_UNIT: Record<PerfKind, string> = { toRoll: 'ft', to50: 'ft', ldgRoll: 'ft', ldg50: 'ft', climb: 'fpm' };

/** One grid of a POH table. values[row][column] = values[altitude][temperature]. */
export interface PerfGrid {
  /** The weight this grid is for, or null if the table has only one weight. */
  weight: number | null;
  altitudes: number[]; // pressure altitude, ft, lowest first
  temps: number[]; // °C, coldest first
  values: (number | null)[][];
  /** Set when the grid was imported from a POH PDF and verified. */
  origin?: GridOrigin;
}

export interface GridOrigin {
  page: number; // PDF page
  printedPage: string | null; // e.g. "5-12"
  /** Read off a chart, so the numbers are estimates. */
  fromGraph: boolean;
  verifiedAt: string;
}

export interface PerfTable {
  grids: PerfGrid[]; // one per weight
}

export type CorrectionKind = 'headwind' | 'tailwind' | 'grass' | 'custom';
export type Phase = 'takeoff' | 'landing';

export interface Correction {
  id: string;
  kind: CorrectionKind;
  appliesTo: Phase | 'both';
  /** headwind: % decrease; tailwind: % increase; grass: % of ground roll added; custom: % added (− to reduce). */
  percent: number;
  /** headwind/tailwind: "for each ___ kt". */
  perKt: number;
  /** tailwind: the POH's maximum tailwind, if it gives one. */
  maxKt: number | null;
  /** custom: its name, e.g. "Wet grass". */
  name: string;
  /** custom: always applied, or a checkbox on the briefing. */
  when: 'always' | 'ask';
}

export interface Performance {
  tables: Partial<Record<PerfKind, PerfTable>>;
  corrections: Correction[];
  /** POH "time, fuel and distance to climb", for the fuel plan. */
  climbTfd?: ClimbTfd;
  /** POH cruise performance table, for the fuel plan. */
  cruise?: CruiseTable;
  /** The RPM you usually cruise at; the briefing reads the cruise table at this RPM. */
  cruiseRpm?: number | null;
  /** Constant-speed propeller: the manifold pressure you usually set (full throttle where the table can't reach it). */
  cruiseMp?: number | null;
}

/** One row of a "time, fuel and distance to climb" table: totals from sea level to this altitude. */
export interface ClimbTfdRow {
  altitude: number; // pressure altitude, ft
  timeMin: number | null;
  fuelGal: number | null;
  distNm: number | null;
}

export interface ClimbTfdTable {
  /** The weight this table is for, or null if the POH gives none. */
  weight: number | null;
  rows: ClimbTfdRow[]; // lowest first
  origin?: GridOrigin;
}

export interface ClimbTfd {
  tables: ClimbTfdTable[]; // one per weight
  /** POH note: "Add 1.1 gallons of fuel for engine start, taxi and takeoff allowance". */
  startTaxiGal: number | null;
  /** POH note: "Increase time, fuel and distance by 10% for each 10 °C above standard temperature". */
  hotPctPer10C: number | null;
}

/** % power, true airspeed and fuel flow at one temperature. */
export interface CruiseCell {
  pct: number | null;
  ktas: number | null;
  gph: number | null;
}

export interface CruiseRow {
  altitude: number; // pressure altitude, ft
  rpm: number;
  /** Manifold pressure, in. Hg, for a constant-speed propeller (182 and the like). Absent for a fixed-pitch propeller. */
  mp?: number | null;
  /** One per temperature column (CruiseTable.isaDevs). */
  cells: CruiseCell[];
}

export interface CruiseTable {
  weight: number | null;
  /** The temperature columns, as °C from standard: usually −20, 0 (standard), +20. */
  isaDevs: number[];
  rows: CruiseRow[];
  origin?: GridOrigin;
}

/** Standard (ISA) temperature at a pressure altitude, °C. */
export const isaTemp = (pa: number) => 15 - (2 * pa) / 1000;

export const blankPerformance = (): Performance => ({ tables: {}, corrections: [] });

// One number format per number of decimals, made once (making one each time is slow).
const FMT: Intl.NumberFormat[] = [];
const fmt = (n: number, digits = 0) => (FMT[digits] ??= new Intl.NumberFormat('en-US', { maximumFractionDigits: digits, minimumFractionDigits: 0 })).format(n);
const ft = (n: number) => `${fmt(Math.round(n))} ft`;

// ---------- Pasting a table ----------

export interface PasteResult {
  altitudes: number[];
  /** One value grid, or two (ground roll, 50 ft) when the POH alternates columns. */
  grids: (number | null)[][][];
  skipped: string[];
}

/** Pulls numbers out of a line. "S.L." means sea level (0); "1,465" is 1465. */
function numbersIn(line: string): number[] {
  const out: number[] = [];
  const re = /S\.?\s?L\.?|-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|[-−]?\d+(?:\.\d+)?/gi;
  for (const m of line.matchAll(re)) {
    const s = m[0].replace(/,/g, '').replace('−', '-');
    out.push(/^s/i.test(s) ? 0 : Number(s));
  }
  return out;
}

/**
 * Reads rows pasted from a spreadsheet, PDF or typed by hand.
 * Each row: altitude, then one value per temperature (or two per temperature
 * when the POH alternates "ground roll | 50 ft" columns). Lines that don't fit
 * (titles, headings) are skipped and listed.
 */
export function parsePastedRows(text: string, tempCount: number): PasteResult {
  const altitudes: number[] = [];
  const single: number[][] = [];
  const paired: number[][] = [];
  const skipped: string[] = [];
  let mode: 'single' | 'paired' | null = null;
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const nums = numbersIn(line);
    const n = nums.length - 1;
    const kind = n === tempCount ? 'single' : n === tempCount * 2 ? 'paired' : null;
    if (!kind || (mode && kind !== mode)) {
      skipped.push(`Line ${i + 1}: expected ${tempCount + 1} or ${tempCount * 2 + 1} numbers, found ${nums.length}: “${line.trim().slice(0, 60)}”`);
      return;
    }
    mode = kind;
    altitudes.push(nums[0]);
    (kind === 'single' ? single : paired).push(nums.slice(1));
  });
  const grids = mode === 'paired'
    ? [paired.map((r) => r.filter((_, j) => j % 2 === 0)), paired.map((r) => r.filter((_, j) => j % 2 === 1))]
    : [single];
  return { altitudes, grids, skipped };
}

/** Temperatures typed as "0, 10, 20, 30, 40" or "0 10 20 30 40". */
export function parseTemps(text: string): number[] {
  return numbersIn(text);
}

/** Problems that would make a table unreadable. Empty = fine. */
export function checkGrid(g: PerfGrid): string[] {
  const errs: string[] = [];
  const ascending = (a: number[]) => a.every((v, i) => i === 0 || v > a[i - 1]);
  if (!g.altitudes.length || !g.temps.length) errs.push('The table is empty.');
  if (!ascending(g.altitudes)) errs.push('Altitudes must go from lowest to highest with no repeats.');
  if (!ascending(g.temps)) errs.push('Temperatures must go from coldest to hottest with no repeats.');
  const blanks = g.values.flat().filter((v) => v === null || !Number.isFinite(v)).length;
  if (blanks) errs.push(`${blanks} blank ${blanks === 1 ? 'cell' : 'cells'}. Conditions that need a blank cell will show “outside the table”.`);
  return errs;
}

// ---------- Reading a table ----------

export interface Lookup {
  value: number | null;
  /** The interpolation, step by step, in plain words. */
  steps: string[];
  /** Where we used the table's edge (conservative). */
  edges: string[];
  /** Why there's no answer, when value is null. */
  outside: string | null;
}

type Bracket = { i0: number; i1: number; t: number; at: number } | { outside: string };

/** Finds where x sits between two entries of a sorted list. */
function bracket(x: number, list: number[], name: string, unit: string, edges: string[]): Bracket {
  const lo = list[0];
  const hi = list[list.length - 1];
  if (x > hi + 1e-9) return { outside: `${name} ${fmt(x, 1)} ${unit} is above the table’s highest, ${fmt(hi)} ${unit}` };
  if (x < lo - 1e-9) {
    edges.push(`${name} ${fmt(x, 1)} ${unit} is below the table’s lowest, ${fmt(lo)} ${unit}. Used ${fmt(lo)} ${unit} (conservative).`);
    return { i0: 0, i1: 0, t: 0, at: lo };
  }
  for (let i = 0; i < list.length - 1; i++) {
    if (x >= list[i] - 1e-9 && x <= list[i + 1] + 1e-9) {
      const t = (x - list[i]) / (list[i + 1] - list[i]);
      if (t < 1e-9) return { i0: i, i1: i, t: 0, at: x };
      if (t > 1 - 1e-9) return { i0: i + 1, i1: i + 1, t: 0, at: x };
      return { i0: i, i1: i + 1, t, at: x };
    }
  }
  return { i0: 0, i1: 0, t: 0, at: lo }; // single-entry list equal to x
}

const blend = (a: number, b: number, t: number) => a + t * (b - a);
const blendText = (a: number, b: number, t: number) =>
  t === 0 ? fmt(a, 1) : `${fmt(a, 1)} + ${t.toFixed(3)} × (${fmt(b, 1)} − ${fmt(a, 1)}) = ${fmt(blend(a, b, t), 1)}`;

function lookupGrid(g: PerfGrid, pa: number, temp: number, prefix: string): Lookup {
  const steps: string[] = [];
  const edges: string[] = [];
  const a = bracket(pa, g.altitudes, 'Pressure altitude', 'ft', edges);
  if ('outside' in a) return { value: null, steps, edges, outside: a.outside };
  const c = bracket(temp, g.temps, 'Temperature', '°C', edges);
  if ('outside' in c) return { value: null, steps, edges, outside: c.outside };

  const cell = (i: number, j: number) => g.values[i]?.[j];
  for (const [i, j] of [[a.i0, c.i0], [a.i1, c.i0], [a.i0, c.i1], [a.i1, c.i1]]) {
    const v = cell(i, j);
    if (v === null || v === undefined || !Number.isFinite(v)) {
      return { value: null, steps, edges, outside: `The POH table gives no figure at ${fmt(g.altitudes[i])} ft, ${fmt(g.temps[j])} °C` };
    }
  }
  const altA = g.altitudes[a.i0], altB = g.altitudes[a.i1];
  const tA = g.temps[c.i0], tB = g.temps[c.i1];
  if (a.t) steps.push(`${prefix}Pressure altitude ${fmt(pa)} ft is ${(a.t * 100).toFixed(1)}% of the way from ${fmt(altA)} to ${fmt(altB)} ft (${a.t.toFixed(3)}).`);
  else steps.push(`${prefix}Pressure altitude: using the ${fmt(altA)} ft row.`);
  if (c.t) steps.push(`${prefix}Temperature ${fmt(temp, 1)} °C is ${(c.t * 100).toFixed(1)}% of the way from ${fmt(tA)} to ${fmt(tB)} °C (${c.t.toFixed(3)}).`);
  else steps.push(`${prefix}Temperature: using the ${fmt(tA)} °C column.`);

  const atCol = (j: number) => {
    const v0 = cell(a.i0, j)!, v1 = cell(a.i1, j)!;
    const v = blend(v0, v1, a.t);
    if (a.t) steps.push(`${prefix}At ${fmt(g.temps[j])} °C: ${fmt(altA)} ft = ${fmt(v0)}, ${fmt(altB)} ft = ${fmt(v1)} → ${blendText(v0, v1, a.t)}`);
    else steps.push(`${prefix}At ${fmt(g.temps[j])} °C, ${fmt(altA)} ft: table value ${fmt(v0)}`);
    return v;
  };
  const x0 = atCol(c.i0);
  if (!c.t) return { value: x0, steps, edges, outside: null };
  const x1 = atCol(c.i1);
  steps.push(`${prefix}Between temperatures: ${blendText(x0, x1, c.t)}`);
  return { value: blend(x0, x1, c.t), steps, edges, outside: null };
}

/** Reads a table at a pressure altitude, temperature and (if the table has weights) weight. */
export function lookupTable(table: PerfTable, pa: number, temp: number, weight: number | null): Lookup {
  const grids = [...table.grids].sort((x, y) => (x.weight ?? 0) - (y.weight ?? 0));
  if (!grids.length) return { value: null, steps: [], edges: [], outside: 'No table entered' };
  if (grids.length === 1 || weight === null) {
    const g = grids[grids.length - 1];
    if (g.weight !== null && weight !== null && weight > g.weight + 0.5) {
      return { value: null, steps: [], edges: [], outside: `Weight ${fmt(weight)} lb is above the table’s ${fmt(g.weight)} lb` };
    }
    const r = lookupGrid(g, pa, temp, grids.length > 1 ? `${fmt(g.weight ?? 0)} lb table: ` : '');
    if (g.weight !== null && weight !== null && weight < g.weight - 0.5) {
      r.edges.unshift(`Weight ${fmt(weight)} lb is below the table’s ${fmt(g.weight)} lb. Used ${fmt(g.weight)} lb (conservative).`);
    }
    return r;
  }

  const edges: string[] = [];
  const w = bracket(weight, grids.map((g) => g.weight ?? 0), 'Weight', 'lb', edges);
  if ('outside' in w) return { value: null, steps: [], edges, outside: w.outside };
  const g0 = grids[w.i0], g1 = grids[w.i1];
  const r0 = lookupGrid(g0, pa, temp, `${fmt(g0.weight!)} lb table: `);
  const merged = (r: Lookup, more?: Lookup): Lookup => ({
    value: r.value,
    steps: [...r.steps, ...(more?.steps ?? [])],
    edges: [...new Set([...edges, ...r.edges, ...(more?.edges ?? [])])],
    outside: r.outside ?? more?.outside ?? null,
  });
  if (r0.value === null || !w.t) return merged(r0);
  const r1 = lookupGrid(g1, pa, temp, `${fmt(g1.weight!)} lb table: `);
  if (r1.value === null) return merged(r1, r0);
  const out = merged(r0, r1);
  out.steps.push(`Weight ${fmt(weight)} lb is ${(w.t * 100).toFixed(1)}% of the way from ${fmt(g0.weight!)} to ${fmt(g1.weight!)} lb: ${blendText(r0.value, r1.value, w.t)}`);
  out.value = blend(r0.value, r1.value, w.t);
  return out;
}

// ---------- Distances with corrections and margin ----------

export interface Conditions {
  pressureAltitude: number;
  tempC: number;
  weight: number;
  /** Wind along the runway in knots: + headwind, − tailwind (already the value to use). */
  headwind: number;
  grass: boolean;
  /** Custom "ask" corrections that are switched on, by id. */
  askOn: string[];
}

export interface DistanceResult {
  phase: Phase;
  roll: number | null; // POH + corrections, before margin
  total: number | null; // over 50 ft, POH + corrections, before margin
  rollReq: number | null; // with margin
  totalReq: number | null;
  steps: string[];
  edges: string[];
  outside: string | null; // why there's no number
  tailwindOverMax: string | null;
  warnings: string[];
}

const applies = (c: Correction, phase: Phase) => c.appliesTo === 'both' || c.appliesTo === phase;

export function computeDistances(perf: Performance, phase: Phase, cond: Conditions, marginPct: number): DistanceResult {
  const kinds: [PerfKind, PerfKind] = phase === 'takeoff' ? ['toRoll', 'to50'] : ['ldgRoll', 'ldg50'];
  const name = phase === 'takeoff' ? 'Takeoff' : 'Landing';
  const res: DistanceResult = { phase, roll: null, total: null, rollReq: null, totalReq: null, steps: [], edges: [], outside: null, tailwindOverMax: null, warnings: [] };

  const rollTable = perf.tables[kinds[0]];
  const totalTable = perf.tables[kinds[1]];
  if (!rollTable?.grids.length && !totalTable?.grids.length) {
    res.outside = `No ${name.toLowerCase()} table in this aircraft’s profile`;
    return res;
  }

  let roll: number | null = null;
  let total: number | null = null;
  for (const [kind, table] of [[kinds[0], rollTable], [kinds[1], totalTable]] as const) {
    if (!table?.grids.length) {
      res.warnings.push(`No “${PERF_LABEL[kind]}” table entered.`);
      continue;
    }
    res.steps.push(`— ${PERF_LABEL[kind]} —`);
    const r = lookupTable(table, cond.pressureAltitude, cond.tempC, cond.weight);
    res.steps.push(...r.steps);
    res.edges.push(...r.edges.filter((e) => !res.edges.includes(e)));
    if (r.value === null) {
      res.outside = `${name} outside the POH table: ${r.outside}`;
      return res;
    }
    res.steps.push(`POH ${PERF_LABEL[kind].toLowerCase()}: ${ft(r.value)}`);
    if (kind === kinds[0]) roll = r.value;
    else total = r.value;
  }

  res.steps.push('— Corrections —');
  const rules = perf.corrections.filter((c) => applies(c, phase));
  const scale = (f: number, why: string) => {
    if (roll !== null) roll *= f;
    if (total !== null) total *= f;
    res.steps.push(`${why}: × ${f.toFixed(3)} → ${[roll !== null && `roll ${ft(roll)}`, total !== null && `50 ft ${ft(total)}`].filter(Boolean).join(', ')}`);
  };

  // 1. Wind
  const hw = cond.headwind;
  if (hw > 0.05) {
    const rule = rules.find((c) => c.kind === 'headwind');
    if (rule && rule.perKt > 0) scale(1 - (rule.percent / 100) * (hw / rule.perKt), `Headwind ${fmt(hw, 1)} kt, −${rule.percent}% per ${rule.perKt} kt`);
    else res.steps.push(`Headwind ${fmt(hw, 1)} kt: no headwind correction entered, so no credit taken.`);
  } else if (hw < -0.05) {
    const tw = -hw;
    const rule = rules.find((c) => c.kind === 'tailwind');
    if (rule && rule.perKt > 0) {
      if (rule.maxKt !== null && tw > rule.maxKt) res.tailwindOverMax = `${name} tailwind ${fmt(tw, 1)} kt is over the POH’s ${rule.maxKt} kt maximum`;
      scale(1 + (rule.percent / 100) * (tw / rule.perKt), `Tailwind ${fmt(tw, 1)} kt, +${rule.percent}% per ${rule.perKt} kt`);
    } else {
      res.warnings.push(`${name} has a ${fmt(tw, 1)} kt tailwind but the profile has no tailwind correction, so the distances aren’t increased for it.`);
      res.steps.push(`Tailwind ${fmt(tw, 1)} kt: no tailwind correction entered.`);
    }
  } else {
    res.steps.push('Wind along the runway: none.');
  }

  // 2. Grass: a % of the ground roll, added to both distances
  if (cond.grass) {
    const rule = rules.find((c) => c.kind === 'grass');
    if (!rule) res.warnings.push(`Grass runway, but the profile has no grass correction for ${phase}.`);
    else if (roll === null) res.warnings.push('Grass correction needs the ground roll table.');
    else {
      const add = (rule.percent / 100) * roll;
      roll += add;
      if (total !== null) total += add;
      res.steps.push(`Dry grass: +${rule.percent}% of ground roll = +${ft(add)} to both → roll ${ft(roll)}${total !== null ? `, 50 ft ${ft(total)}` : ''}`);
    }
  }

  // 3. Other POH corrections
  for (const c of rules.filter((r) => r.kind === 'custom')) {
    if (c.when === 'ask' && !cond.askOn.includes(c.id)) continue;
    scale(1 + c.percent / 100, `${c.name || 'Correction'} ${c.percent >= 0 ? '+' : ''}${c.percent}%`);
  }

  // 4. Your margin
  const m = 1 + marginPct / 100;
  res.roll = roll;
  res.total = total;
  res.rollReq = roll === null ? null : roll * m;
  res.totalReq = total === null ? null : total * m;
  res.steps.push('— Your safety margin —');
  res.steps.push(`+${marginPct}% (× ${m.toFixed(2)}): ${[res.rollReq !== null && `roll ${ft(res.rollReq)}`, res.totalReq !== null && `50 ft ${ft(res.totalReq)}`].filter(Boolean).join(', ')}`);
  return res;
}

/** Rate of climb (fpm) with steps, or why not. No corrections or margin. */
export function climbRate(perf: Performance, pa: number, temp: number, weight: number): Lookup | null {
  const t = perf.tables.climb;
  return t?.grids.length ? lookupTable(t, pa, temp, weight) : null;
}

// ---------- Runways ----------

/** "7002x150" → 7002 (feet). */
export function runwayLengthFt(dimension: string | undefined | null): number | null {
  const m = /^\s*(\d+)\s*x/i.exec(dimension ?? '');
  return m ? Number(m[1]) : null;
}

/** Turf or grass surface codes from the airport data. */
export function isGrass(surface: string | undefined | null): boolean {
  return /^(T|G|TURF|GRASS|GRS|TRF)/i.test((surface ?? '').trim());
}

export type CheckStatus = 'ok' | 'caution' | 'fail';

export interface RunwayCheck {
  runway: string; // runway end, e.g. "22"
  lengthFt: number | null;
  surface: string | null;
  grass: boolean;
  headwind: number; // the value used: + head, − tail
  windNote: string;
  result: DistanceResult;
  status: CheckStatus;
  reason: string;
}

export interface WindInput {
  wdir: number | 'VRB' | null;
  wspd: number | null;
  wgst: number | null;
  variation: number;
}

/**
 * Wind to use for performance on one runway end:
 * headwind credit from the steady wind only; tailwind uses the gust if stronger.
 * Variable wind counts as a full tailwind (worst case).
 */
export function windForPerformance(w: WindInput, end: { name: string; heading: number }): { headwind: number; note: string } {
  if (w.wspd === null) return { headwind: 0, note: 'Wind not reported; no correction' };
  const worst = Math.max(w.wspd, w.wgst ?? 0);
  if (worst === 0) return { headwind: 0, note: 'Calm' };
  if (w.wdir === 'VRB' || w.wdir === null) return { headwind: -worst, note: `Variable ${worst} kt, counted as a tailwind` };
  const windMag = (((w.wdir - w.variation) % 360) + 360) % 360;
  const c = windOnRunway(windMag, w.wspd, w.wgst, end);
  if (c.headwind >= 0) return { headwind: c.headwind, note: `${fmt(c.headwind, 1)} kt headwind (steady wind; no gust credit)` };
  const tail = Math.max(-c.headwind, -(c.gustHeadwind ?? c.headwind));
  return { headwind: -tail, note: `${fmt(tail, 1)} kt tailwind${c.gustHeadwind !== null ? ' (using gusts)' : ''}` };
}

export interface AirportPerfInput {
  phase: Phase;
  runways: Runway[];
  wind: WindInput;
  pressureAltitude: number;
  tempC: number;
  weight: number;
  /** Lengths typed in for runways the airport data has no length for, by runway end or id. */
  lengthOverrides: Record<string, number>;
  /** null = go by the airport data's surface. */
  grassOverride: boolean | null;
  askOn: string[];
}

/** Checks every runway end. Sorted the same way as runway winds: most headwind first. */
export function checkRunways(perf: Performance, input: AirportPerfInput, marginPct: number): RunwayCheck[] {
  const out: RunwayCheck[] = [];
  for (const r of input.runways) {
    if (/^H/i.test(r.id)) continue; // helipads
    const grass = input.grassOverride ?? isGrass(r.surface);
    for (const end of runwayEnds([r], input.wind.variation)) {
      const length = runwayLengthFt(r.dimension) ?? input.lengthOverrides[end.name] ?? input.lengthOverrides[r.id] ?? null;
      const w = windForPerformance(input.wind, end);
      const result = computeDistances(perf, input.phase, {
        pressureAltitude: input.pressureAltitude,
        tempC: input.tempC,
        weight: input.weight,
        headwind: w.headwind,
        grass,
        askOn: input.askOn,
      }, marginPct);
      const { status, reason } = grade(result, length);
      out.push({ runway: end.name, lengthFt: length, surface: r.surface ?? null, grass, headwind: w.headwind, windNote: w.note, result, status, reason });
    }
  }
  return out.sort((a, b) => b.headwind - a.headwind);
}

/** NO-GO if you can't lift off/stop on the runway (with margin) or we can't tell; CAUTION if you can't clear 50 ft. */
export function grade(r: DistanceResult, lengthFt: number | null): { status: CheckStatus; reason: string } {
  const what = r.phase === 'takeoff' ? 'takeoff' : 'landing';
  if (r.outside) return { status: 'fail', reason: r.outside };
  if (r.tailwindOverMax) return { status: 'fail', reason: r.tailwindOverMax };
  if (lengthFt === null) return { status: 'caution', reason: 'Runway length unknown' };
  if (r.rollReq !== null && r.rollReq > lengthFt) {
    return { status: 'fail', reason: `${capital(what)} ground roll with margin ${ft(r.rollReq)} is ${ft(r.rollReq - lengthFt)} longer than the ${ft(lengthFt)} runway` };
  }
  if (r.totalReq !== null && r.totalReq > lengthFt) {
    return { status: 'caution', reason: `${capital(what)} distance over 50 ft with margin ${ft(r.totalReq)} is ${ft(r.totalReq - lengthFt)} longer than the ${ft(lengthFt)} runway` };
  }
  if (r.warnings.length) return { status: 'caution', reason: r.warnings[0] };
  return { status: 'ok', reason: `${capital(what)} fits with your margin` };
}

const capital = (s: string) => s[0].toUpperCase() + s.slice(1);

/** Typical Cessna 172/182 POH notes, as a starting point. Check them against your POH. */
export function cessnaCorrections(newId: () => string): Correction[] {
  const base = { maxKt: null, name: '', when: 'always' as const };
  return [
    { ...base, id: newId(), kind: 'headwind', appliesTo: 'both', percent: 10, perKt: 9 },
    { ...base, id: newId(), kind: 'tailwind', appliesTo: 'both', percent: 10, perKt: 2, maxKt: 10 },
    { ...base, id: newId(), kind: 'grass', appliesTo: 'takeoff', percent: 15, perKt: 0 },
    { ...base, id: newId(), kind: 'grass', appliesTo: 'landing', percent: 45, perKt: 0 },
  ];
}

// ---------- Climb and cruise, for the fuel plan ----------

export interface ClimbResult {
  timeMin: number;
  fuelGal: number;
  distNm: number;
  steps: string[];
  edges: string[];
}

/** One table's time, fuel and distance from sea level to pa, blended between rows. */
function tfdAt(t: ClimbTfdTable, pa: number, edges: string[]): { time: number; fuel: number; dist: number } | { outside: string } {
  const rows = [...t.rows].sort((a, b) => a.altitude - b.altitude);
  if (!rows.length) return { outside: 'The climb table is empty' };
  const b = bracket(pa, rows.map((r) => r.altitude), 'Altitude', 'ft', edges);
  if ('outside' in b) return { outside: `Climb: ${b.outside}` };
  const r0 = rows[b.i0], r1 = rows[b.i1];
  const vals = [r0.timeMin, r0.fuelGal, r0.distNm, r1.timeMin, r1.fuelGal, r1.distNm];
  if (vals.some((v) => v === null || !Number.isFinite(v))) return { outside: `The climb table gives no figure at ${fmt(r0.altitude)} or ${fmt(r1.altitude)} ft` };
  return {
    time: blend(r0.timeMin!, r1.timeMin!, b.t),
    fuel: blend(r0.fuelGal!, r1.fuelGal!, b.t),
    dist: blend(r0.distNm!, r1.distNm!, b.t),
  };
}

/**
 * Time, fuel and distance to climb from the field (pressure altitude `fromPa`) to `toPa`:
 * the POH table's value at the top minus its value at the field, as the POH says.
 * Then the POH's hot-day increase, using how far the field temperature is above standard.
 * Weight: between two tables we blend; above the heaviest is outside; below the lightest uses it (conservative).
 */
export function climbBetween(perf: Performance, fromPa: number, toPa: number, fieldTempC: number, weight: number): ClimbResult | { outside: string } {
  const c = perf.climbTfd;
  const tables = [...(c?.tables ?? [])].filter((t) => t.rows.length).sort((a, b) => (a.weight ?? 0) - (b.weight ?? 0));
  if (!c || !tables.length) return { outside: 'No time, fuel and distance to climb table' };
  const steps: string[] = [];
  const edges: string[] = [];
  const low = Math.min(fromPa, toPa);
  if (toPa <= fromPa) return { timeMin: 0, fuelGal: 0, distNm: 0, steps: ['Cruise altitude is at or below the field: no climb.'], edges };

  const one = (t: ClimbTfdTable) => {
    const top = tfdAt(t, toPa, edges);
    const bottom = tfdAt(t, Math.max(low, Math.min(...t.rows.map((r) => r.altitude))), []);
    if ('outside' in top) return top;
    if ('outside' in bottom) return bottom;
    const name = t.weight !== null && tables.length > 1 ? `${fmt(t.weight)} lb table: ` : '';
    steps.push(`${name}from sea level to ${fmt(toPa)} ft: ${fmt(top.time, 1)} min, ${fmt(top.fuel, 2)} gal, ${fmt(top.dist, 1)} NM`);
    steps.push(`${name}from sea level to the field (${fmt(fromPa)} ft): ${fmt(bottom.time, 1)} min, ${fmt(bottom.fuel, 2)} gal, ${fmt(bottom.dist, 1)} NM`);
    return { time: top.time - bottom.time, fuel: top.fuel - bottom.fuel, dist: top.dist - bottom.dist };
  };

  let r: { time: number; fuel: number; dist: number } | { outside: string };
  const heaviest = tables[tables.length - 1];
  if (tables.length === 1 || tables.some((t) => t.weight === null)) {
    const t = tables.length === 1 ? tables[0] : heaviest;
    if (t.weight !== null && weight > t.weight + 0.5) return { outside: `Weight ${fmt(weight)} lb is above the climb table’s ${fmt(t.weight)} lb` };
    if (t.weight !== null && weight < t.weight - 0.5) edges.push(`Weight ${fmt(weight)} lb is below the climb table’s ${fmt(t.weight)} lb. Used ${fmt(t.weight)} lb (conservative).`);
    r = one(t);
  } else {
    const w = bracket(weight, tables.map((t) => t.weight!), 'Weight', 'lb', edges);
    if ('outside' in w) return { outside: `Climb: ${w.outside}` };
    const a = one(tables[w.i0]);
    if ('outside' in a || !w.t) r = a;
    else {
      const b = one(tables[w.i1]);
      if ('outside' in b) r = b;
      else {
        r = { time: blend(a.time, b.time, w.t), fuel: blend(a.fuel, b.fuel, w.t), dist: blend(a.dist, b.dist, w.t) };
        steps.push(`Weight ${fmt(weight)} lb is ${(w.t * 100).toFixed(1)}% of the way from ${fmt(tables[w.i0].weight!)} to ${fmt(tables[w.i1].weight!)} lb.`);
      }
    }
  }
  if ('outside' in r) return r;
  steps.push(`Climb (top minus field): ${fmt(r.time, 1)} min, ${fmt(r.fuel, 2)} gal, ${fmt(r.dist, 1)} NM`);

  const above = fieldTempC - isaTemp(fromPa);
  if (c.hotPctPer10C && above > 0) {
    const f = 1 + (c.hotPctPer10C / 100) * (above / 10);
    r = { time: r.time * f, fuel: r.fuel * f, dist: r.dist * f };
    steps.push(`Field ${fmt(fieldTempC, 1)} °C is ${fmt(above, 1)} °C above standard (${fmt(isaTemp(fromPa), 1)} °C): +${c.hotPctPer10C}% per 10 °C, × ${f.toFixed(3)} → ${fmt(r.time, 1)} min, ${fmt(r.fuel, 2)} gal, ${fmt(r.dist, 1)} NM`);
  } else if (c.hotPctPer10C) {
    steps.push(`Field ${fmt(fieldTempC, 1)} °C is not above standard (${fmt(isaTemp(fromPa), 1)} °C): no hot-day increase.`);
  }
  return { timeMin: r.time, fuelGal: r.fuel, distNm: r.dist, steps, edges };
}

export interface CruiseResult {
  ktas: number;
  gph: number;
  pct: number | null;
  steps: string[];
  edges: string[];
}

/**
 * True airspeed and fuel flow at a pressure altitude, RPM and outside air temperature.
 * Blends between the altitudes the table gives for that RPM, and between its temperature columns.
 * Outside the table's altitudes for that RPM is outside (an altitude the RPM can't be used at, or no figure).
 * Colder than the coldest column uses that column; hotter than the hottest is outside.
 */
export function cruiseAt(perf: Performance, pa: number, rpm: number, oatC: number, mp: number | null = null): CruiseResult | { outside: string } {
  const t = perf.cruise;
  if (!t?.rows.length) return { outside: 'No cruise performance table' };
  const atRpm = t.rows.filter((r) => r.rpm === rpm);
  if (!atRpm.length) return { outside: `The cruise table has no ${rpm} RPM rows` };
  const steps: string[] = [];
  const edges: string[] = [];
  // Constant-speed propeller: at each altitude the row for your manifold pressure, or the
  // highest one the table gives below it (full throttle, where the engine can't make your MP).
  const usesMp = atRpm.some((r) => r.mp !== null && r.mp !== undefined);
  if (usesMp && mp === null) return { outside: 'No usual manifold pressure set' };
  const byAlt = new Map<number, CruiseRow>();
  const fullThrottle: string[] = [];
  for (const alt of [...new Set(atRpm.map((r) => r.altitude))].sort((a, b) => a - b)) {
    const here = atRpm.filter((r) => r.altitude === alt);
    if (!usesMp) { byAlt.set(alt, here[0]); continue; }
    const exact = here.find((r) => r.mp === mp);
    const lower = here.filter((r) => (r.mp ?? Infinity) < mp!).sort((a, b) => b.mp! - a.mp!)[0];
    const row = exact ?? lower;
    if (!row) continue;
    if (!exact) fullThrottle.push(`${fmt(alt)} ft: ${row.mp} in`);
    byAlt.set(alt, row);
  }
  const rows = [...byAlt.values()].sort((a, b) => a.altitude - b.altitude);
  const setting = usesMp ? `${rpm} RPM, ${mp} in` : `${rpm} RPM`;
  if (!rows.length) return { outside: `The cruise table has no rows for ${setting}` };
  const lo = rows[0].altitude, hi = rows[rows.length - 1].altitude;
  if (pa < lo - 1e-9 || pa > hi + 1e-9) return { outside: `The cruise table gives ${setting} only from ${fmt(lo)} to ${fmt(hi)} ft` };
  const a = bracket(pa, rows.map((r) => r.altitude), 'Altitude', 'ft', edges);
  if ('outside' in a) return a;
  const dev = oatC - isaTemp(pa);
  const devs = t.isaDevs;
  const c = bracket(dev, devs, 'Temperature from standard', '°C', []);
  if ('outside' in c) return { outside: `Outside air ${fmt(oatC, 0)} °C is ${fmt(dev, 0)} °C from standard, hotter than the cruise table’s ${fmt(devs[devs.length - 1])} °C column` };
  if (dev < devs[0] - 1e-9) edges.push(`Outside air is ${fmt(dev, 0)} °C from standard, colder than the table’s ${fmt(devs[0])} °C column. Used that column.`);

  const pick = (k: keyof CruiseCell) => {
    const v = (i: number, j: number) => rows[i].cells[j]?.[k] ?? null;
    const corners = [v(a.i0, c.i0), v(a.i1, c.i0), v(a.i0, c.i1), v(a.i1, c.i1)];
    if (corners.some((x) => x === null || !Number.isFinite(x))) return null;
    return blend(blend(corners[0]!, corners[1]!, a.t), blend(corners[2]!, corners[3]!, a.t), c.t);
  };
  const ktas = pick('ktas');
  const gph = pick('gph');
  if (ktas === null || gph === null) return { outside: `The cruise table gives no figure for ${setting} near ${fmt(pa)} ft at that temperature` };
  const r0 = rows[a.i0].altitude, r1 = rows[a.i1].altitude;
  steps.push(a.t ? `${fmt(pa)} ft is ${(a.t * 100).toFixed(1)}% of the way from the ${fmt(r0)} to the ${fmt(r1)} ft rows at ${setting}.` : `Using the ${fmt(r0)} ft, ${setting} row.`);
  const ft = fullThrottle.filter((x) => x.startsWith(`${fmt(r0)} ft`) || x.startsWith(`${fmt(r1)} ft`));
  if (ft.length) steps.push(`Full throttle: the table’s highest manifold pressure below ${mp} in at ${ft.join(', ')}.`);
  steps.push(`Outside air ${fmt(oatC, 1)} °C is ${fmt(dev, 1)} °C from standard (${fmt(isaTemp(pa), 1)} °C)${c.t ? `, ${(c.t * 100).toFixed(1)}% of the way from the ${fmt(devs[c.i0])} to the ${fmt(devs[c.i1])} °C column` : ''}.`);
  steps.push(`True airspeed ${fmt(ktas, 1)} kt, fuel flow ${fmt(gph, 2)} gal/hr`);
  return { ktas, gph, pct: pick('pct'), steps, edges };
}

/** The RPMs in the cruise table, highest first. */
export const cruiseRpms = (t: CruiseTable | undefined) => [...new Set((t?.rows ?? []).map((r) => r.rpm))].sort((a, b) => b - a);

/** The manifold pressures in the cruise table at an RPM, highest first (empty for a fixed-pitch propeller). */
export const cruiseMps = (t: CruiseTable | undefined, rpm: number | null | undefined) =>
  [...new Set((t?.rows ?? []).filter((r) => r.rpm === rpm && r.mp !== null && r.mp !== undefined).map((r) => r.mp!))].sort((a, b) => b - a);

/** True when the cruise table has a manifold pressure column. */
export const cruiseHasMp = (t: CruiseTable | undefined) => (t?.rows ?? []).some((r) => r.mp !== null && r.mp !== undefined);

/** Highest altitude the climb and cruise tables both cover at this RPM. */
export function tableCeiling(perf: Performance, rpm: number): number | null {
  const climbTop = Math.max(...(perf.climbTfd?.tables ?? []).flatMap((t) => t.rows.map((r) => r.altitude)));
  const cruiseTop = Math.max(...(perf.cruise?.rows ?? []).filter((r) => r.rpm === rpm).map((r) => r.altitude));
  const top = Math.min(climbTop, cruiseTop);
  return Number.isFinite(top) ? top : null;
}

// ---------- Pasting climb and cruise tables ----------

/** Numbers in a line, with dashes ("- - -", "—") as blanks. Words are ignored. */
function cellsIn(line: string): (number | null)[] {
  const t = line.replace(/-\s+-\s+-/g, ' — ').replace(/(^|\s)(-{2,}|[—–])(?=\s|$)/g, ' — ');
  const out: (number | null)[] = [];
  for (const tok of t.split(/\s+/).filter(Boolean)) {
    if (tok === '—') out.push(null);
    else if (/^S\.?L\.?$/i.test(tok)) out.push(0);
    else if (/^[-−]?\d{1,3}(,\d{3})+(\.\d+)?$|^[-−]?\d+(\.\d+)?$/.test(tok)) out.push(Number(tok.replace(/,/g, '').replace('−', '-')));
  }
  return out;
}

/**
 * "Time, fuel and distance to climb" rows. Each line: the pressure altitude first,
 * and time, fuel and distance as the last three numbers (columns between, like
 * temperature, climb speed and rate, are skipped).
 */
export function parseClimbRows(text: string): { rows: ClimbTfdRow[]; skipped: string[] } {
  const rows: ClimbTfdRow[] = [];
  const skipped: string[] = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const n = cellsIn(line);
    if (n.length < 4 || n[0] === null) {
      skipped.push(`Line ${i + 1}: needs the altitude and then time, fuel and distance: “${line.trim().slice(0, 60)}”`);
      return;
    }
    const [timeMin, fuelGal, distNm] = n.slice(-3);
    rows.push({ altitude: n[0], timeMin, fuelGal, distNm });
  });
  return { rows: rows.sort((a, b) => a.altitude - b.altitude), skipped };
}

/**
 * Cruise rows. Each line: altitude, RPM, (manifold pressure if `hasMp`), then % power,
 * KTAS and GPH for each temperature column. Like the POH prints it, a line can leave out
 * the altitude (and RPM) to use the ones above it. A heading like "PRESSURE ALTITUDE 4000 FEET"
 * or "SEA LEVEL" sets the altitude for the rows under it.
 */
export function parseCruiseRows(text: string, columns: number, hasMp = false): { rows: CruiseRow[]; skipped: string[] } {
  const rows: CruiseRow[] = [];
  const skipped: string[] = [];
  const need = columns * 3;
  const keys = hasMp ? 3 : 2; // altitude, RPM, (MP)
  let alt: number | null = null;
  let rpm: number | null = null;
  text.split(/\r?\n/).forEach((line, i) => {
    if (!line.trim()) return;
    const heading = /ALTITUDE\s+(SEA\s+LEVEL|[\d,]+)/i.exec(line);
    if (heading && cellsIn(line.replace(heading[0], '')).length < need) {
      alt = /SEA/i.test(heading[1]) ? 0 : Number(heading[1].replace(/,/g, ''));
      rpm = null;
      return;
    }
    const n = cellsIn(line);
    const lead = n.length - need; // how many of altitude / RPM / MP this line gives
    if (lead < 1 || lead > keys || n.slice(0, lead).some((x) => x === null) || (lead < keys - 1 && rpm === null) || (lead < keys && alt === null)) {
      skipped.push(`Line ${i + 1}: expected ${hasMp ? 'altitude, RPM, MP' : 'altitude, RPM'} and ${need} numbers (${columns} × % power, KTAS, GPH), found ${n.length}: “${line.trim().slice(0, 60)}”`);
      return;
    }
    const head = n.slice(0, lead) as number[];
    if (lead === keys) [alt, rpm] = head;
    else if (lead === keys - 1 && hasMp) rpm = head[0];
    else if (!hasMp) rpm = head[0];
    const mp = hasMp ? head[head.length - 1] : null;
    if (rpm === null || rpm < 1000 || rpm > 3500) {
      skipped.push(`Line ${i + 1}: no RPM (1,000–3,500) where expected: “${line.trim().slice(0, 60)}”`);
      return;
    }
    const vals = n.slice(lead);
    rows.push({ altitude: alt!, rpm, ...(hasMp ? { mp } : {}), cells: Array.from({ length: columns }, (_, j) => ({ pct: vals[j * 3], ktas: vals[j * 3 + 1], gph: vals[j * 3 + 2] })) });
  });
  return { rows: rows.sort((a, b) => a.altitude - b.altitude || b.rpm - a.rpm || (b.mp ?? 0) - (a.mp ?? 0)), skipped };
}
