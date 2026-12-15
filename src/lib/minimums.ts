// Your personal minimums, and saving them in the browser.
import { readJson, writeJson } from './storage';

export interface Minimums {
  ceilingFt: number; // lowest ceiling you'll accept
  visibilitySm: number; // lowest visibility you'll accept
  maxCrosswindKt: number; // most crosswind you'll accept
  maxGustKt: number; // highest gust you'll accept
  perfMarginPct: number; // added on top of POH takeoff and landing distances
  routeNotamNm: number; // show airspace NOTAMs this close to the route
  navaidNm: number; // show NOTAMs for VORs and NDBs this close to the route
  fuelReserveMin: number; // fuel you want left at landing, minutes at cruise burn
  maxCruiseAltFt: number; // highest altitude the fuel plan suggests
  shortestRunwayFt: number; // alternates: shortest runway, when the aircraft has no POH landing table
  alternateNm: number; // look for alternates this close to the destination
  stopGroundMin: number; // time on the ground at a fuel stop
  pirepNm: number; // show pilot reports this close to the route
  pirepHours: number; // and this recent
}

export const DEFAULT_MINIMUMS: Minimums = {
  ceilingFt: 3000,
  visibilitySm: 5,
  maxCrosswindKt: 12,
  maxGustKt: 20,
  perfMarginPct: 50,
  routeNotamNm: 10,
  navaidNm: 25,
  fuelReserveMin: 60,
  maxCruiseAltFt: 12500, // above this you need oxygen after 30 minutes
  shortestRunwayFt: 3000,
  alternateNm: 50,
  stopGroundMin: 45,
  pirepNm: 25,
  pirepHours: 2,
};

/** Flag anything within this fraction of a limit as CAUTION (0.1 = 10%). */
export const CAUTION_BUFFER = 0.1;

const KEY = 'runup.minimums';

/** Defaults, with any saved values that are real numbers on top (in case storage holds junk). */
export function cleanMinimums(saved: unknown): Minimums {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Partial<Record<keyof Minimums, unknown>>;
  const result = { ...DEFAULT_MINIMUMS };
  for (const k of Object.keys(result) as (keyof Minimums)[]) {
    const v = s[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100_000) result[k] = v;
  }
  return result;
}

/** The copy kept in the app's storage (used the first time, before anything is in the database). */
export function loadMinimums(): Minimums {
  return cleanMinimums(readJson<unknown>(KEY, {}));
}

export function saveMinimums(m: Minimums): void {
  writeJson(KEY, m);
}
