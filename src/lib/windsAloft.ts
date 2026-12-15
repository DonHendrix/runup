// Winds and temperatures aloft from the official FB forecast (often called the FD),
// from aviationweather.gov through the Worker, like the METARs.
//
// The FB lists about 175 places. For each it gives wind and temperature at
// 3,000, 6,000, 9,000, 12,000 and 18,000 ft (and higher). We blend the places
// near the route into one wind for each height, then blend between heights.
//
// How a group reads: "2635+03" = from 260° true at 35 kt, +3 °C.
//   "9900" = light and variable. Direction 51–86 means 100 kt or more:
//   "7315" = from 230° at 115 kt. Above 24,000 ft temperatures have no sign and are below zero.
//   No wind is given for a height within 1,500 ft of the ground there, and no temperature at 3,000 ft.
import { distanceNm, type LatLon } from './geo';
import { readJson, writeJson } from './storage';

export interface FbGroup {
  dir: number | null; // degrees true; null = light and variable
  spd: number; // knots
  temp: number | null; // °C
}

export interface FbForecast {
  /** The product's header lines, for the "Show the math". */
  basedOn: string;
  validAt: number; // seconds since 1970
  useFrom: number;
  useTo: number;
  /** Levels in the product, feet. */
  levels: number[];
  /** Station id → level → group (missing level = not given). */
  stations: Record<string, Record<number, FbGroup>>;
}

// ---------- Reading the text ----------

/** "1400" → seconds after midnight. */
const hhmm = (s: string) => Number(s.slice(0, 2)) * 3600 + Number(s.slice(2, 4)) * 60;

/** A day-of-month and time ("221800") as the date closest to `nowSec`. */
function dayTime(ddhhmm: string, nowSec: number): number {
  const now = new Date(nowSec * 1000);
  const day = Number(ddhhmm.slice(0, 2));
  let best = 0;
  for (const dm of [-1, 0, 1]) {
    const t = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + dm, day) / 1000 + hhmm(ddhhmm.slice(2));
    if (!best || Math.abs(t - nowSec) < Math.abs(best - nowSec)) best = t;
  }
  return best;
}

export function decodeGroup(g: string, level: number): FbGroup | null {
  const m = /^(\d{2})(\d{2})([+-]?\d{2})?$/.exec(g);
  if (!m) return null;
  let dd = Number(m[1]);
  let ss = Number(m[2]);
  let temp: number | null = m[3] === undefined ? null : Number(m[3]);
  if (temp !== null && !/^[+-]/.test(m[3]!) && level > 24000) temp = -temp;
  if (dd === 99) return { dir: null, spd: 0, temp };
  if (dd >= 51 && dd <= 86) {
    dd -= 50;
    ss += 100;
  }
  if (dd > 36) return null;
  return { dir: (dd * 10) % 360, spd: ss, temp };
}

/**
 * Reads FB text. Groups are matched to levels by where they end on the line,
 * because a missing level is left blank and the groups don't shift.
 */
export function parseFb(text: string, nowSec: number): FbForecast | null {
  const lines = text.split(/\r?\n/);
  const based = /DATA BASED ON (\d{6})Z/.exec(text);
  const valid = /VALID (\d{6})Z\s+FOR USE (\d{4})-(\d{4})Z/.exec(text);
  if (!valid) return null;
  const validAt = dayTime(valid[1], nowSec);
  const day = validAt - (validAt % 86400);
  let useFrom = day + hhmm(valid[2]);
  if (useFrom > validAt) useFrom -= 86400;
  let useTo = day + hhmm(valid[3]);
  if (useTo < validAt) useTo += 86400;

  const out: FbForecast = {
    basedOn: based ? `Data based on ${based[1].slice(2, 6)}Z on the ${based[1].slice(0, 2)}` : '',
    validAt, useFrom, useTo, levels: [], stations: {},
  };
  let cols: { level: number; end: number }[] = [];
  for (const line of lines) {
    if (/^\s*FT\s/.test(line)) {
      cols = [...line.matchAll(/\d{4,5}/g)].map((m) => ({ level: Number(m[0]), end: m.index! + m[0].length }));
      for (const c of cols) if (!out.levels.includes(c.level)) out.levels.push(c.level);
      continue;
    }
    const id = /^([A-Z0-9]{3})\s/.exec(line);
    if (!id || !cols.length) continue;
    const row: Record<number, FbGroup> = {};
    for (const m of line.slice(3).matchAll(/\S+/g)) {
      const end = 3 + m.index! + m[0].length;
      const col = cols.reduce((a, b) => (Math.abs(b.end - end) < Math.abs(a.end - end) ? b : a));
      if (Math.abs(col.end - end) > 3) continue;
      const g = decodeGroup(m[0], col.level);
      if (g) row[col.level] = g;
    }
    if (Object.keys(row).length) out.stations[id[1]] = { ...(out.stations[id[1]] ?? {}), ...row };
  }
  out.levels.sort((a, b) => a - b);
  return Object.keys(out.stations).length ? out : null;
}

// ---------- Fetching ----------

const FORECASTS = ['06', '12', '24'] as const;

async function getText(path: string): Promise<string> {
  const r = await fetch(`/api/data/${path}`);
  if (r.status === 204) return '';
  if (!r.ok) throw new Error(`Weather service replied ${r.status}`);
  return r.text();
}

/** The 6, 12 and 24 hour forecasts (any that come back). */
export async function fetchFbForecasts(nowSec: number): Promise<FbForecast[]> {
  const one = async (fcst: string) => {
    for (const region of ['all', 'us']) {
      const f = parseFb(await getText(`windtemp?region=${region}&level=low&fcst=${fcst}`).catch(() => ''), nowSec);
      if (f) return f;
    }
    return null;
  };
  return (await Promise.all(FORECASTS.map(one))).filter((f): f is FbForecast => !!f);
}

/** The forecast meant for this time: its "for use" window holds it, else the closest valid time. */
export function forecastFor(list: FbForecast[], atSec: number): FbForecast | null {
  return list.find((f) => atSec >= f.useFrom && atSec < f.useTo)
    ?? [...list].sort((a, b) => Math.abs(a.validAt - atSec) - Math.abs(b.validAt - atSec))[0]
    ?? null;
}

// Where each FB place is. They're named after VORs, so we look them up as navaids,
// and any not found as airports ("K" + id). Kept in this browser: they don't move.
const POINTS_KEY = 'runup.fbPoints';

interface NavaidJson { id?: string; icaoId?: string; lat?: number | string; lon?: number | string; latitude?: number | string; longitude?: number | string }

const toPoint = (x: NavaidJson): LatLon | null => {
  const lat = Number(x.lat ?? x.latitude);
  const lon = Number(x.lon ?? x.longitude);
  return Number.isFinite(lat) && Number.isFinite(lon) && (lat !== 0 || lon !== 0) ? { lat, lon } : null;
};

async function getJsonList(path: string): Promise<NavaidJson[]> {
  const t = await getText(path).catch(() => '');
  try {
    const d = JSON.parse(t);
    return Array.isArray(d) ? d : [];
  } catch {
    return [];
  }
}

export async function fbPoints(ids: string[]): Promise<Record<string, LatLon>> {
  const known = readJson<Record<string, LatLon>>(POINTS_KEY, {});
  const missing = ids.filter((id) => !known[id]);
  if (missing.length) {
    for (const x of await getJsonList(`navaid?ids=${missing.join(',')}&format=json`)) {
      const p = toPoint(x);
      if (x.id && p && missing.includes(x.id)) known[x.id] = p;
    }
    const still = missing.filter((id) => !known[id]);
    if (still.length) {
      for (const x of await getJsonList(`stationinfo?ids=${still.map((id) => `K${id}`).join(',')}&format=json`)) {
        const p = toPoint(x);
        const id = (x.icaoId ?? x.id ?? '').replace(/^K/, '');
        if (p && still.includes(id)) known[id] = p;
      }
    }
    writeJson(POINTS_KEY, known);
  }
  return Object.fromEntries(ids.filter((id) => known[id]).map((id) => [id, known[id]]));
}

// ---------- Winds along the route ----------

export interface LevelWind {
  level: number; // ft
  dir: number; // degrees true, the wind is from
  spd: number; // kt
  temp: number | null; // °C
}

export interface RouteWinds {
  forecast: { basedOn: string; validAt: number; useFrom: number; useTo: number };
  /** One wind per level, blended along the route. */
  levels: LevelWind[];
  /** FB places used, nearest first. */
  stations: { id: string; nm: number }[];
}

/** Use FB places within this distance of a point on the route. */
export const FB_RADIUS_NM = 200;
const NEAREST = 4;

const RAD = Math.PI / 180;
/** Wind "from dir at spd" as east/north parts of where the air goes. */
const toUV = (dir: number | null, spd: number) => (dir === null ? { u: 0, v: 0 } : { u: -spd * Math.sin(dir * RAD), v: -spd * Math.cos(dir * RAD) });
const fromUV = (u: number, v: number) => ({ dir: Math.round(((Math.atan2(-u, -v) / RAD) + 360) % 360), spd: Math.hypot(u, v) });

/**
 * Blends the FB places near the route. Points every ~25 NM along the line (along each leg, with waypoints); at each,
 * the nearest few places within FB_RADIUS_NM, weighted by 1/distance². Then the route average.
 */
export function routeWinds(f: FbForecast, points: Record<string, LatLon>, from: LatLon, to: LatLon, ...more: LatLon[]): RouteWinds | null {
  // With waypoints, `more` carries on the path after `to`: points along every leg.
  const path = [from, to, ...more];
  const samples: LatLon[] = [];
  for (let k = 1; k < path.length; k++) {
    const a = path[k - 1], b = path[k];
    const n = Math.max(2, Math.ceil(distanceNm(a, b) / 25) + 1);
    for (let i = k === 1 ? 0 : 1; i < n; i++) samples.push({ lat: a.lat + ((b.lat - a.lat) * i) / (n - 1), lon: a.lon + ((b.lon - a.lon) * i) / (n - 1) });
  }
  const used = new Map<string, number>();
  const acc: Record<number, { u: number; v: number; uw: number; t: number; tw: number }> = {};
  for (const s of samples) {
    const near = Object.entries(points)
      .filter(([id]) => f.stations[id])
      .map(([id, p]) => ({ id, nm: distanceNm(s, p) }))
      .filter((x) => x.nm <= FB_RADIUS_NM)
      .sort((a, b) => a.nm - b.nm)
      .slice(0, NEAREST);
    for (const level of f.levels) {
      const here = near.filter((x) => f.stations[x.id][level]);
      if (!here.length) continue;
      let u = 0, v = 0, w = 0, t = 0, tw = 0;
      for (const x of here) {
        const g = f.stations[x.id][level];
        const wt = 1 / Math.max(10, x.nm) ** 2;
        const uv = toUV(g.dir, g.spd);
        u += uv.u * wt; v += uv.v * wt; w += wt;
        if (g.temp !== null) { t += g.temp * wt; tw += wt; }
        used.set(x.id, Math.min(used.get(x.id) ?? Infinity, distanceToLine(x.id)));
      }
      const a = (acc[level] ??= { u: 0, v: 0, uw: 0, t: 0, tw: 0 });
      a.u += u / w; a.v += v / w; a.uw += 1;
      if (tw) { a.t += t / tw; a.tw += 1; }
    }
  }
  function distanceToLine(id: string) {
    return Math.min(...samples.map((s) => distanceNm(s, points[id])));
  }
  const levels: LevelWind[] = f.levels.filter((l) => acc[l]?.uw).map((l) => {
    const a = acc[l];
    const w = fromUV(a.u / a.uw, a.v / a.uw);
    return { level: l, dir: w.dir, spd: Math.round(w.spd), temp: a.tw ? Math.round(a.t / a.tw) : null };
  });
  if (!levels.length) return null;
  return {
    forecast: { basedOn: f.basedOn, validAt: f.validAt, useFrom: f.useFrom, useTo: f.useTo },
    levels,
    stations: [...used.entries()].sort((a, b) => a[1] - b[1]).map(([id, nm]) => ({ id, nm: Math.round(nm) })),
  };
}

export interface WindAt {
  dir: number;
  spd: number;
  /** Outside air temperature, °C. */
  temp: number;
  note: string;
}

/**
 * Wind and temperature at an altitude: blended between the two levels around it.
 * Below the lowest level, that level's wind. Missing temperatures (3,000 ft has none)
 * come from the nearest level with one, at the standard 2 °C per 1,000 ft.
 */
export function windAt(w: RouteWinds, alt: number): WindAt | null {
  const ls = w.levels;
  if (!ls.length) return null;
  const tempOf = (a: number) => {
    const withT = ls.filter((l) => l.temp !== null);
    if (!withT.length) return 15 - (2 * a) / 1000;
    const lo = [...withT].reverse().find((l) => l.level <= a);
    const hi = withT.find((l) => l.level >= a);
    if (lo && hi && hi.level !== lo.level) return lo.temp! + ((a - lo.level) / (hi.level - lo.level)) * (hi.temp! - lo.temp!);
    const n = lo ?? hi!;
    return n.temp! - (2 * (a - n.level)) / 1000;
  };
  const temp = Math.round(tempOf(alt) * 10) / 10;
  if (alt <= ls[0].level) return { dir: ls[0].dir, spd: ls[0].spd, temp, note: alt < ls[0].level ? `Using the ${ls[0].level.toLocaleString('en-US')} ft wind (lowest given)` : '' };
  const top = ls[ls.length - 1];
  if (alt >= top.level) return { dir: top.dir, spd: top.spd, temp, note: alt > top.level ? `Using the ${top.level.toLocaleString('en-US')} ft wind (highest given)` : '' };
  const i = ls.findIndex((l) => l.level >= alt);
  const a = ls[i - 1], b = ls[i];
  const t = (alt - a.level) / (b.level - a.level);
  const ua = toUV(a.dir, a.spd), ub = toUV(b.dir, b.spd);
  const r = fromUV(ua.u + t * (ub.u - ua.u), ua.v + t * (ub.v - ua.v));
  return { dir: r.dir, spd: Math.round(r.spd), temp, note: `Between the ${a.level.toLocaleString('en-US')} and ${b.level.toLocaleString('en-US')} ft winds` };
}
