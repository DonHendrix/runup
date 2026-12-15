// The route & fuel plan: for each VFR cruising altitude, climb and cruise from
// the POH tables, the wind there, ground speed, time and fuel; then the best one.
//
//   Taxi      the larger of your loading's taxi fuel and the POH's start/taxi allowance
//   Climb     POH time, fuel and distance to climb (zero wind, as the POH gives it)
//   Cruise    the rest of the distance at the cruise table's speed and fuel flow, with the wind
//   Descent   counted as cruise: a bit more fuel than a real descent, so on the safe side
//   Reserve   your minutes at the cruise fuel flow; also the legal 30 min (day) / 45 min (night)
//
// With waypoints, the route is flown as legs: each leg has its own course, winds aloft,
// heading and ground speed. The climb comes out of the first leg (or spills into the next).
// One cruise altitude is used for the whole trip; a leg flown the other way gets a CAUTION
// when that altitude is wrong for its direction.
import { climbBetween, cruiseAt, cruiseHasMp, tableCeiling, type Performance } from './performance';
import { windAt, type RouteWinds } from './windsAloft';
import type { LatLon } from './geo';
import type { ExtraChecks, Finding } from './verdict';

/** Leave out an altitude whose cruise part would be shorter than this. */
export const MIN_CRUISE_MIN = 5;
/** Shortest-time ties within this many minutes go to the lower fuel burn. */
export const TIE_MIN = 2;
/** CAUTION when you'd land within this many minutes of your reserve. */
export const RESERVE_CAUTION_MIN = 15;
export const LEGAL_DAY_MIN = 30;
export const LEGAL_NIGHT_MIN = 45;

const RAD = Math.PI / 180;
// One number format per number of decimals, made once (making one each time is slow, and fuel stops plan hundreds of flights).
const FMT: Intl.NumberFormat[] = [];
const fmt = (n: number, d = 0) => (FMT[d] ??= new Intl.NumberFormat('en-US', { maximumFractionDigits: d, minimumFractionDigits: d })).format(n);
const norm = (d: number) => ((d % 360) + 360) % 360;
export const hm = (min: number) => `${Math.floor(Math.round(min) / 60)}:${String(Math.round(min) % 60).padStart(2, '0')}`;

// ---------- Wind triangle ----------

export interface Triangle {
  /** + headwind, − tailwind, along the course. */
  headwind: number;
  crosswind: number;
  /** Heading correction, degrees (+ right). */
  wca: number;
  gs: number;
}

/** Ground speed on a true course with true airspeed tas and wind from dir at spd. */
export function windTriangle(courseTrue: number, tas: number, dir: number, spd: number): Triangle {
  const a = (dir - courseTrue) * RAD;
  const headwind = spd * Math.cos(a);
  const crosswind = spd * Math.sin(a);
  const s = Math.max(-1, Math.min(1, crosswind / tas));
  const wca = Math.asin(s);
  return { headwind, crosswind, wca: wca / RAD, gs: tas * Math.cos(wca) - headwind };
}

// ---------- Which altitudes ----------

/**
 * VFR cruising altitudes (FAR 91.159): magnetic course 0–179° odd thousands + 500,
 * 180–359° even thousands + 500. From 1,000 ft above the higher airport to `max`.
 */
export function vfrAltitudes(courseMag: number, highestFieldFt: number, max: number): number[] {
  const east = norm(courseMag) < 180;
  const out: number[] = [];
  for (let k = 1; k <= 20; k++) {
    const alt = k * 1000 + 500;
    if ((k % 2 === 1) !== east) continue;
    if (alt < highestFieldFt + 1000 || alt > max) continue;
    out.push(alt);
  }
  return out;
}

// ---------- Day or night ----------

/** Sun's height above the horizon, degrees (NOAA's short method; good to a fraction of a degree). */
export function sunElevation(p: LatLon, atSec: number): number {
  const d = atSec / 86400 - 10957.5; // days since 2000-01-01 12:00 UTC
  const g = norm(357.529 + 0.98560028 * d) * RAD;
  const q = norm(280.459 + 0.98564736 * d);
  const L = norm(q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const e = (23.439 - 0.00000036 * d) * RAD;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / RAD;
  const gmst = norm(280.46061837 + 360.98564736629 * d);
  const ha = norm(gmst + p.lon - ra) * RAD;
  const lat = p.lat * RAD;
  return Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha)) / RAD;
}

/** FAR night: from the end of evening civil twilight (sun 6° below the horizon). */
export const isNight = (p: LatLon, atSec: number) => sunElevation(p, atSec) < -6;

// ---------- The plan ----------

/** One leg of the route (a direct flight is one leg). */
export interface PlanLeg {
  from: string;
  to: string;
  a: LatLon;
  b: LatLon;
  distanceNm: number;
  courseTrue: number;
  /** Magnetic variation at the start of the leg, east positive. */
  variation: number;
  winds: RouteWinds | null;
}

export interface PlanInput {
  perf: Performance;
  from: LatLon;
  to: LatLon;
  distanceNm: number;
  courseTrue: number;
  /** Magnetic variation at the departure, east positive. */
  variation: number;
  depElevFt: number;
  destElevFt: number;
  /** Departure field pressure altitude and temperature (from the METAR). */
  depPa: number;
  depTempC: number;
  takeoffWeight: number;
  fuelOnBoardGal: number;
  /** Taxi and run-up fuel from your loading. */
  loadingTaxiGal: number;
  winds: RouteWinds | null;
  reserveMin: number;
  maxAltitudeFt: number;
  departSec: number;
  /** What "best" means: quickest (the default) or least fuel. */
  pickBy?: 'time' | 'fuel';
  /** With waypoints: the legs, in order (distanceNm is then their total, winds the whole route's). */
  legs?: PlanLeg[];
}

/** One leg at one altitude. */
export interface LegOption {
  from: string;
  to: string;
  distNm: number;
  courseTrue: number;
  courseMag: number;
  /** The heading to fly, magnetic (course + wind correction). */
  headingMag: number;
  wind: { dir: number; spd: number; temp: number; note: string } | null;
  tri: Triangle;
  tas: number;
  gph: number;
  /** The part of the climb on this leg. */
  climb: { timeMin: number; fuelGal: number; distNm: number };
  cruise: { distNm: number; timeMin: number; fuelGal: number };
  timeMin: number;
  fuelGal: number;
  /** false = the altitude is for the other direction on this leg (VFR odd/even thousands + 500). */
  vfrOk: boolean;
}

export interface AltitudeOption {
  altitude: number;
  wind: { dir: number; spd: number; temp: number; note: string } | null;
  tri: Triangle;
  tas: number;
  gph: number;
  pct: number | null;
  climb: { timeMin: number; fuelGal: number; distNm: number };
  cruise: { distNm: number; timeMin: number; fuelGal: number };
  timeMin: number;
  /** Climb + cruise (what the W&B burns between takeoff and landing). */
  tripGal: number;
  steps: string[];
  edges: string[];
  /** Each leg (one for a direct flight). With several legs, wind/tri/tas/gph above are for the whole route. */
  legs: LegOption[];
}

export interface Fuel {
  option: AltitudeOption;
  onBoard: number;
  taxi: number;
  taxiNote: string;
  landing: number;
  /** Minutes of cruise fuel left on landing. */
  landingMin: number;
  reserveGal: number;
  legalMin: number;
  night: boolean;
  arriveSec: number;
  status: 'ok' | 'caution' | 'fail';
  reason: string;
}

export interface FlightPlan {
  /** Direct course, departure to destination. */
  courseMag: number;
  /** Which VFR altitudes are offered: east-bound (odd + 500) or west-bound (even + 500). With legs, the direction of most of the distance. */
  eastbound: boolean;
  options: AltitudeOption[];
  /** Altitudes left out, and why. */
  skipped: { altitude: number; why: string }[];
  /** The suggested one: quickest or least fuel, as you chose. */
  best: AltitudeOption | null;
  quickest: AltitudeOption | null;
  leastFuel: AltitudeOption | null;
  chosen: Fuel | null;
  /** Why there's no plan (no tables, no RPM…). */
  missing: string | null;
  noWinds: boolean;
}

/** The legs to fly: the waypoint legs, or the one direct leg. */
export function planLegs(i: PlanInput): PlanLeg[] {
  return i.legs?.length ? i.legs : [{ from: '', to: '', a: i.from, b: i.to, distanceNm: i.distanceNm, courseTrue: i.courseTrue, variation: i.variation, winds: i.winds }];
}

/** VFR cruising altitudes apply more than 3,000 ft above the ground (FAR 91.159). */
export function vfrAltitudeOk(altitude: number, courseMag: number, highestFieldFt: number): boolean {
  if (altitude < highestFieldFt + 3000) return true;
  return (norm(courseMag) < 180) === (Math.floor(altitude / 1000) % 2 === 1);
}

const degT = (n: number) => `${String(Math.round(norm(n)) % 360).padStart(3, '0')}°`;

function option(i: PlanInput, rpm: number, altitude: number): AltitudeOption | { why: string } {
  const legs = planLegs(i);
  const multi = legs.length > 1;
  // Cruise at each leg's own temperature, then the climb (once, from the departure).
  const looked = [];
  for (const L of legs) {
    const w = L.winds ? windAt(L.winds, altitude) : null;
    const oat = w?.temp ?? 15 - (2 * altitude) / 1000;
    const cr = cruiseAt(i.perf, altitude, rpm, oat, i.perf.cruiseMp ?? null);
    if ('outside' in cr) return { why: cr.outside };
    looked.push({ L, w, cr });
  }
  const cl = climbBetween(i.perf, i.depPa, altitude, i.depTempC, i.takeoffWeight);
  if ('outside' in cl) return { why: cl.outside };
  const highest = Math.max(i.depElevFt, i.destElevFt);

  const out: LegOption[] = [];
  const legSteps: string[] = [];
  let climbLeft = cl.distNm;
  for (const [k, { L, w, cr }] of looked.entries()) {
    const tri = windTriangle(L.courseTrue, cr.ktas, w?.dir ?? 0, w?.spd ?? 0);
    if (tri.gs < 20) return { why: multi ? `Ground speed would be under 20 kt on ${L.from} → ${L.to}` : 'Ground speed would be under 20 kt' };
    const last = k === looked.length - 1;
    const climbNm = last ? climbLeft : Math.min(L.distanceNm, climbLeft);
    climbLeft -= climbNm;
    const share = cl.distNm > 0 ? climbNm / cl.distNm : k === 0 ? 1 : 0;
    const cruiseNm = Math.max(0, L.distanceNm - climbNm);
    const cruiseMin = (cruiseNm / tri.gs) * 60;
    const cruiseGal = (cruiseMin / 60) * cr.gph;
    const courseMag = norm(L.courseTrue - L.variation);
    const leg: LegOption = {
      from: L.from, to: L.to, distNm: L.distanceNm, courseTrue: L.courseTrue, courseMag,
      headingMag: norm(L.courseTrue + tri.wca - L.variation),
      wind: w, tri, tas: cr.ktas, gph: cr.gph,
      climb: { timeMin: cl.timeMin * share, fuelGal: cl.fuelGal * share, distNm: climbNm },
      cruise: { distNm: cruiseNm, timeMin: cruiseMin, fuelGal: cruiseGal },
      timeMin: cl.timeMin * share + cruiseMin,
      fuelGal: cl.fuelGal * share + cruiseGal,
      vfrOk: vfrAltitudeOk(altitude, courseMag, highest),
    };
    out.push(leg);
    const windLine = w ? `Wind ${String(w.dir).padStart(3, '0')}° true at ${w.spd} kt, ${fmt(w.temp)} °C${w.note ? ` (${w.note})` : ''}` : 'No winds aloft: worked out with no wind.';
    const courseLine = `Course ${String(Math.round(L.courseTrue)).padStart(3, '0')}° true: ${tri.headwind >= 0 ? `${fmt(tri.headwind, 1)} kt headwind` : `${fmt(-tri.headwind, 1)} kt tailwind`}, ${fmt(Math.abs(tri.crosswind), 1)} kt crosswind, heading correction ${fmt(tri.wca, 1)}°`;
    const gsLine = `Ground speed ${fmt(cr.ktas, 1)} × cos(${fmt(tri.wca, 1)}°) ${tri.headwind >= 0 ? '−' : '+'} ${fmt(Math.abs(tri.headwind), 1)} = ${fmt(tri.gs, 1)} kt`;
    if (!multi) {
      legSteps.push('— Cruise —', ...cr.steps, windLine, courseLine, gsLine,
        `Cruise distance ${fmt(i.distanceNm, 1)} − ${fmt(cl.distNm, 1)} climb = ${fmt(cruiseNm, 1)} NM; at ${fmt(tri.gs, 1)} kt = ${fmt(cruiseMin, 1)} min; at ${fmt(cr.gph, 2)} gal/hr = ${fmt(cruiseGal, 2)} gal`);
    } else {
      legSteps.push(`— Leg ${k + 1}: ${L.from} → ${L.to}, ${fmt(L.distanceNm, 1)} NM —`, ...cr.steps, windLine, courseLine, gsLine,
        `Heading ${degT(leg.headingMag)} magnetic (course ${degT(L.courseTrue)} true ${tri.wca >= 0 ? '+' : '−'} ${fmt(Math.abs(tri.wca), 1)}° correction, variation ${fmt(Math.abs(L.variation), 1)}° ${L.variation >= 0 ? 'E' : 'W'})`,
        climbNm > 0
          ? `Climb ${fmt(climbNm, 1)} NM of this leg (${fmt(leg.climb.timeMin, 1)} min, ${fmt(leg.climb.fuelGal, 2)} gal); cruise ${fmt(cruiseNm, 1)} NM at ${fmt(tri.gs, 1)} kt = ${fmt(cruiseMin, 1)} min; at ${fmt(cr.gph, 2)} gal/hr = ${fmt(cruiseGal, 2)} gal`
          : `Cruise ${fmt(cruiseNm, 1)} NM at ${fmt(tri.gs, 1)} kt = ${fmt(cruiseMin, 1)} min; at ${fmt(cr.gph, 2)} gal/hr = ${fmt(cruiseGal, 2)} gal`);
      if (!leg.vfrOk) legSteps.push(`This leg is ${courseMag < 180 ? 'east' : 'west'}-bound (${degT(courseMag)} magnetic): ${fmt(altitude)} ft is a${courseMag < 180 ? ' west' : 'n east'}-bound VFR altitude.`);
    }
  }

  const sum = (f: (l: LegOption) => number) => out.reduce((t, l) => t + f(l), 0);
  const cruiseNm = sum((l) => l.cruise.distNm);
  const cruiseMin = sum((l) => l.cruise.timeMin);
  const cruiseGal = sum((l) => l.cruise.fuelGal);
  const first = out[0];
  // One set of numbers for the whole route: averaged over the cruise.
  const tas = multi && cruiseMin > 0 ? sum((l) => l.tas * l.cruise.timeMin) / cruiseMin : first.tas;
  const gph = multi && cruiseMin > 0 ? (cruiseGal / cruiseMin) * 60 : first.gph;
  const tri: Triangle = multi && cruiseNm > 0
    ? { headwind: sum((l) => l.tri.headwind * l.cruise.distNm) / cruiseNm, crosswind: sum((l) => Math.abs(l.tri.crosswind) * l.cruise.distNm) / cruiseNm, wca: 0, gs: cruiseNm / (cruiseMin / 60) }
    : first.tri;
  const wind = multi ? (i.winds ? windAt(i.winds, altitude) : null) ?? first.wind : first.wind;
  const steps = ['— Climb —', ...cl.steps, ...legSteps];
  if (multi) steps.push(`Whole route: ${fmt(i.distanceNm, 1)} NM, climb ${fmt(cl.timeMin, 1)} min + cruise ${fmt(cruiseMin, 1)} min = ${fmt(cl.timeMin + cruiseMin, 1)} min; ${fmt(cl.fuelGal, 2)} + ${fmt(cruiseGal, 2)} = ${fmt(cl.fuelGal + cruiseGal, 2)} gal`);
  steps.push('Descent counted as cruise (no POH descent table): slightly more fuel than a real descent.');
  return {
    altitude, wind, tri, tas, gph, pct: looked[0].cr.pct,
    climb: { timeMin: cl.timeMin, fuelGal: cl.fuelGal, distNm: cl.distNm },
    cruise: { distNm: cruiseNm, timeMin: cruiseMin, fuelGal: cruiseGal },
    timeMin: cl.timeMin + cruiseMin,
    tripGal: cl.fuelGal + cruiseGal,
    steps, edges: [...new Set([...cl.edges, ...looked.flatMap((x) => x.cr.edges)])],
    legs: out,
  };
}

/** Shortest time (ties within TIE_MIN minutes go to the lower fuel burn), or
 *  least fuel (an exact tie goes to the quicker one). */
export function pickBest(list: AltitudeOption[], by: 'time' | 'fuel' = 'time'): AltitudeOption | null {
  if (!list.length) return null;
  if (by === 'fuel') {
    return [...list].sort((a, b) => a.tripGal - b.tripGal || a.timeMin - b.timeMin)[0];
  }
  const fastest = Math.min(...list.map((o) => o.timeMin));
  return list.filter((o) => o.timeMin <= fastest + TIE_MIN).sort((a, b) => a.tripGal - b.tripGal || a.timeMin - b.timeMin)[0];
}

export function fuelFor(i: PlanInput, o: AltitudeOption): Fuel {
  const poh = i.perf.climbTfd?.startTaxiGal ?? null;
  const taxi = Math.max(i.loadingTaxiGal, poh ?? 0);
  const taxiNote = poh !== null && poh > i.loadingTaxiGal
    ? `POH start, taxi and takeoff allowance (${fmt(poh, 1)} gal; your loading says ${fmt(i.loadingTaxiGal, 1)})`
    : `From your loading${poh !== null ? ` (POH allowance ${fmt(poh, 1)} gal)` : ''}`;
  const landing = i.fuelOnBoardGal - taxi - o.tripGal;
  const landingMin = (landing / o.gph) * 60;
  const reserveGal = (i.reserveMin / 60) * o.gph;
  const arriveSec = i.departSec + o.timeMin * 60;
  const night = isNight(i.from, i.departSec) || isNight(i.to, arriveSec);
  const legalMin = night ? LEGAL_NIGHT_MIN : LEGAL_DAY_MIN;
  let status: Fuel['status'] = 'ok';
  let reason = `Fuel at landing ${fmt(landing, 1)} gal (${hm(landingMin)}) covers your ${i.reserveMin} min reserve`;
  if (landing < 0) {
    status = 'fail';
    reason = `Not enough fuel: the trip needs ${fmt(taxi + o.tripGal, 1)} gal and ${fmt(i.fuelOnBoardGal, 1)} gal is on board`;
  } else if (landingMin < legalMin) {
    status = 'fail';
    reason = `Fuel at landing ${fmt(landing, 1)} gal is only ${Math.round(landingMin)} min, under the legal ${legalMin} min ${night ? 'night' : 'day'} VFR reserve (FAR 91.151)`;
  } else if (landing < reserveGal) {
    status = 'fail';
    reason = `Fuel at landing ${fmt(landing, 1)} gal is only ${Math.round(landingMin)} min, under your ${i.reserveMin} min reserve (${fmt(reserveGal, 1)} gal)`;
  } else if (landingMin < i.reserveMin + RESERVE_CAUTION_MIN) {
    status = 'caution';
    reason = `Fuel at landing ${fmt(landing, 1)} gal is ${Math.round(landingMin)} min, within ${RESERVE_CAUTION_MIN} min of your ${i.reserveMin} min reserve`;
  }
  return { option: o, onBoard: i.fuelOnBoardGal, taxi, taxiNote, landing, landingMin, reserveGal, legalMin, night, arriveSec, status, reason };
}

/** Works out every altitude, picks the best, and the fuel at the chosen one (the best, unless you picked another). */
export function planFlight(i: PlanInput, chosenAltitude: number | null): FlightPlan {
  const courseMag = norm(i.courseTrue - i.variation);
  const legs = planLegs(i);
  const east = legs.length > 1
    ? legs.reduce((t, l) => t + (norm(l.courseTrue - l.variation) < 180 ? l.distanceNm : -l.distanceNm), 0) >= 0
    : courseMag < 180;
  const base: FlightPlan = { courseMag, eastbound: east, options: [], skipped: [], best: null, quickest: null, leastFuel: null, chosen: null, missing: null, noWinds: !i.winds };
  const rpm = i.perf.cruiseRpm ?? null;
  if (!i.perf.cruise?.rows.length) return { ...base, missing: 'No cruise performance table in this aircraft’s profile yet. Add it under Aircraft → Edit → Performance tables.' };
  if (!i.perf.climbTfd?.tables.some((t) => t.rows.length)) return { ...base, missing: 'No time, fuel and distance to climb table in this aircraft’s profile yet. Add it under Aircraft → Edit → Performance tables.' };
  if (!rpm) return { ...base, missing: 'No usual cruise RPM set. Pick one under Aircraft → Edit → Performance tables → Cruise.' };
  if (cruiseHasMp(i.perf.cruise) && !i.perf.cruiseMp) return { ...base, missing: 'No usual manifold pressure set. Pick one under Aircraft → Edit → Performance tables → Cruise.' };

  const ceiling = tableCeiling(i.perf, rpm) ?? 0;
  const top = Math.min(i.maxAltitudeFt, ceiling);
  const alts = vfrAltitudes(east ? 90 : 270, Math.max(i.depElevFt, i.destElevFt), top);
  const skipped: FlightPlan['skipped'] = [];
  const options: AltitudeOption[] = [];
  for (const alt of alts) {
    const o = option(i, rpm, alt);
    if ('why' in o) skipped.push({ altitude: alt, why: o.why });
    else options.push(o);
  }
  // Short trips: keep the lowest altitude, and leave out ones with too little cruise.
  const kept = options.filter((o, k) => k === 0 || (o.cruise.timeMin >= MIN_CRUISE_MIN && o.climb.distNm < i.distanceNm));
  for (const o of options) if (!kept.includes(o)) skipped.push({ altitude: o.altitude, why: `Less than ${MIN_CRUISE_MIN} min of cruise` });
  skipped.sort((a, b) => a.altitude - b.altitude);
  if (!alts.length) skipped.push({ altitude: top, why: `No VFR cruising altitude between 1,000 ft above the airports and ${fmt(top)} ft (your maximum or the top of the POH tables)` });

  const quickest = pickBest(kept, 'time');
  const leastFuel = pickBest(kept, 'fuel');
  const best = i.pickBy === 'fuel' ? leastFuel : quickest;
  const pick = kept.find((o) => o.altitude === chosenAltitude) ?? best;
  return { ...base, options: kept, skipped, best, quickest, leastFuel, chosen: pick ? fuelFor(i, pick) : null };
}

/** The plan as briefing findings: short of fuel is NO-GO, close to the reserve CAUTION. */
export function planChecks(p: FlightPlan | null, tail: string): ExtraChecks | undefined {
  if (!p || p.missing) return undefined;
  const findings: Finding[] = [];
  if (!p.chosen) {
    findings.push({ level: 'fail', title: `${tail}: no cruise altitude works`, detail: p.skipped[0] ? `${fmt(p.skipped[0].altitude)} ft: ${p.skipped[0].why}` : 'Outside the POH climb and cruise tables' });
    return { checked: 1, passed: 0, findings };
  }
  const f = p.chosen;
  if (f.status !== 'ok') findings.push({ level: f.status === 'fail' ? 'fail' : 'caution', title: `${tail} fuel: ${f.reason}`, detail: `Route & fuel at ${fmt(f.option.altitude)} ft` });
  for (const l of f.option.legs.filter((x) => !x.vfrOk)) {
    const alt = f.option.altitude;
    findings.push({
      level: 'caution',
      title: `Leg ${l.from} → ${l.to} is ${l.courseMag < 180 ? 'east' : 'west'}-bound: ${fmt(alt)} ft is a${l.courseMag < 180 ? ' west' : 'n east'}-bound VFR altitude`,
      detail: `Use ${fmt(alt - 1000)} or ${fmt(alt + 1000)} ft on this leg (FAR 91.159, more than 3,000 ft above the ground)`,
    });
  }
  if (p.noWinds) findings.push({ level: 'caution', title: 'Winds aloft not available', detail: 'Fuel was worked out with no wind' });
  return { checked: 1, passed: f.status === 'ok' ? 1 : 0, findings };
}
