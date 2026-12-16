// TFRs, SIGMETs, AIRMETs, Center Weather Advisories and PIREPs along your route,
// and what they mean for the go / no-go.
//
//   TFR      route goes through one that's active while you fly = NO-GO
//            (CAUTION when its floor is 1,000 ft or more above your cruise altitude)
//            within TFR_NEAR_NM of the route = CAUTION
//   SIGMET   touches your route while you fly = NO-GO; within SIGMET_NEAR_NM = CAUTION
//   CWA      touches your route while you fly = CAUTION
//   AIRMET   on your route at your times = CAUTION for IFR, mountains obscured, low turbulence,
//            strong surface wind, low-level wind shear, and icing at your cruise altitude.
//            Freezing level and high-altitude turbulence are information only.
//   PIREP    last few hours, near the route, within PIREP_ALT_FT of your cruise altitude:
//            severe turbulence or icing = NO-GO, moderate = CAUTION, light = shown only
//
// Anything above 18,000 ft (jet PIREPs, high turbulence) is hidden unless you open it.
// The weather products come from aviationweather.gov through the Worker; TFRs from /api/tfrs.
import type { RouteLine, RouteTfr, TfrResult } from './apiTypes';
import { zTime } from './decode';
import { alongPathNm, distanceToPathNm, fitRoute, pathBox, type LatLon } from './geo';
import type { Minimums } from './minimums';
import { checkPath, type Shape } from './shapes';
import type { Finding } from './verdict';

export const TFR_NEAR_NM = 3;
export const SIGMET_NEAR_NM = 20;
export const PIREP_ALT_FT = 3000;
/** Above this, it doesn't matter to the airplanes Runup is for. */
export const HIGH_FT = 18000;
/** When the cruise altitude isn't known yet. */
const ASSUMED_TOP_FT = 12500;
/** A G-AIRMET snapshot counts for this long either side of its time (they come every 3 hours). */
const SNAPSHOT_SPAN_SEC = 90 * 60;
/** How far from the route SIGMETs and AIRMETs are drawn on the map. */
const MAP_NM = 60;

// ---------- What aviationweather.gov sends (only the fields used) ----------

type Num = number | string | null | undefined;
interface Coord { lat: Num; lon: Num }

export interface AirSigmet {
  airSigmetType?: string; // SIGMET, AIRMET, OUTLOOK
  hazard?: string; // CONVECTIVE, TURB, ICE, IFR, MTN OBSCN, ASH...
  severity?: Num;
  seriesId?: string;
  alphaChar?: string;
  validTimeFrom?: Num;
  validTimeTo?: Num;
  altitudeLow1?: Num;
  altitudeHi1?: Num;
  movementDir?: Num;
  movementSpd?: Num;
  rawAirSigmet?: string;
  coords?: Coord[];
}

export interface GAirmet {
  tag?: string;
  forecastHour?: Num;
  validTime?: string;
  hazard?: string; // IFR, MT_OBSC, TURB-LO, TURB-HI, ICE, FZLVL, M_FZLVL, SFC_WND, LLWS
  product?: string; // SIERRA, TANGO, ZULU
  base?: Num; // hundreds of feet, or SFC / FZL
  top?: Num;
  fzlbase?: Num;
  level?: Num; // freezing level contours: hundreds of feet, or SFC
  due_to?: string | null;
  geometryType?: string; // AREA or LINE
  coords?: Coord[];
}

export interface Cwa {
  cwsu?: string;
  name?: string;
  seriesId?: string;
  validTimeFrom?: Num;
  validTimeTo?: Num;
  hazard?: string;
  qualifier?: string;
  base?: Num;
  top?: Num;
  rawText?: string;
  coords?: Coord[];
}

export interface Pirep {
  obsTime?: Num;
  lat?: Num;
  lon?: Num;
  fltLvl?: Num; // hundreds of feet
  acType?: string;
  tbInt1?: string; tbType1?: string;
  icgInt1?: string; icgType1?: string;
  tbInt2?: string; icgInt2?: string;
  wxString?: string;
  pirepType?: string; // PIREP or Urgent PIREP
  rawOb?: string;
}

export interface HazardData {
  tfr: TfrResult | null;
  sigmets: AirSigmet[] | null; // null = couldn't be fetched
  gairmets: GAirmet[] | null;
  cwas: Cwa[] | null;
  pireps: Pirep[] | null;
}

// ---------- Small helpers ----------

const num = (v: Num): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Seconds since 1970, from seconds, milliseconds or an ISO time. */
export function toSec(v: Num): number | null {
  if (typeof v === 'string' && !/^\d+(\.\d+)?$/.test(v.trim())) {
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? null : ms / 1000;
  }
  const n = num(v);
  if (n === null) return null;
  return n > 1e11 ? n / 1000 : n;
}

/** "200" → 20,000 ft; "SFC" → 0; "FZL" → the freezing level, if given. */
function hundreds(v: Num, fzl?: Num): number | null {
  if (typeof v === 'string') {
    const s = v.trim().toUpperCase();
    if (s === 'SFC') return 0;
    if (s === 'FZL') return fzl === undefined ? null : hundreds(fzl);
  }
  const n = num(v);
  return n === null ? null : n * 100;
}

function shapeOf(coords: Coord[] | undefined): Shape | null {
  const p = (coords ?? []).map((c) => [num(c.lat), num(c.lon)] as const).filter((x): x is [number, number] => x[0] !== null && x[1] !== null);
  return p.length >= 3 ? { p: p.map(([a, b]) => [a, b] as [number, number]) } : null;
}

const linePoints = (coords: Coord[] | undefined): LatLon[] =>
  (coords ?? []).map((c) => ({ lat: num(c.lat)!, lon: num(c.lon)! })).filter((p) => p.lat !== null && p.lon !== null && Number.isFinite(p.lat) && Number.isFinite(p.lon));

/** Extra points every ~5 NM along a line, so its distance to the route is right between its corners. */
function densify(pts: LatLon[]): LatLon[] {
  const out: LatLon[] = [];
  for (let k = 0; k < pts.length; k++) {
    if (k > 0) {
      const a = pts[k - 1], b = pts[k];
      const n = Math.min(100, Math.ceil(Math.hypot(b.lat - a.lat, b.lon - a.lon) * 12));
      for (let i = 1; i < n; i++) out.push({ lat: a.lat + ((b.lat - a.lat) * i) / n, lon: a.lon + ((b.lon - a.lon) * i) / n });
    }
    out.push(pts[k]);
  }
  return out;
}

const ft = (n: number) => `${Math.round(n).toLocaleString('en-US')} ft`;
const alt = (n: number) => (n >= HIGH_FT ? `FL${String(Math.round(n / 100)).padStart(3, '0')}` : ft(n));
const clock = (sec: number) => `${new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (${zTime(sec)})`;
const after = (nm: number) => (nm < 1 ? 'at the departure' : `${Math.round(nm)} NM after departure`);
const where = (hit: { offRouteNm: number; alongNm: number; direction: string }) =>
  hit.offRouteNm === 0
    ? `on your route, ${after(hit.alongNm)}`
    : `${hit.offRouteNm < 1 ? hit.offRouteNm.toFixed(1) : Math.round(hit.offRouteNm)} NM ${hit.direction} of your route, ${after(hit.alongNm)}`;
const overlaps = (from: number | null, to: number | null, a: number, b: number) => (from ?? -Infinity) < b && (to ?? Infinity) > a;

// ---------- The result ----------

export type HazardKind = 'tfr' | 'sigmet' | 'cwa' | 'airmet' | 'pirep';
/** fail / caution count in the verdict; info is shown; off = not while you fly, or not at your altitude (gray). */
export type HazardLevel = 'fail' | 'caution' | 'info' | 'off';

export interface HazardItem {
  kind: HazardKind;
  level: HazardLevel;
  key: string;
  title: string; // "FDC 6/1870 VIP TFR"
  detail: string; // what, how high, when, where
  /** For sorting and the card: how far along / off the route. */
  alongNm: number;
  offRouteNm: number;
  /** Shown in the card (the map also draws ones further away). */
  onCard: boolean;
  /** Above 18,000 ft: folded away. */
  high?: boolean;
  /** For the map. */
  shapes: Shape[];
  point?: LatLon;
  /** AIRMETs: SIERRA, TANGO, ZULU (map color). PIREPs: turbulence or icing (map symbol). */
  sub?: string;
  /** PIREP intensity, for the map color. */
  intensity?: 'light' | 'moderate' | 'severe';
  raw?: string;
}

export interface HazardContext {
  path: LatLon[];
  departSec: number;
  arriveSec: number;
  nowSec: number;
  /** Your planned cruise altitude (MSL), when the Route & fuel card has one. */
  cruiseFt: number | null;
  minimums: Pick<Minimums, 'pirepNm' | 'pirepHours'>;
}

// ---------- TFRs ----------

function tfrItem(t: RouteTfr, ctx: HazardContext): HazardItem {
  const dep = ctx.departSec, arr = ctx.arriveSec;
  const sec = (iso?: string) => (iso ? Date.parse(iso) / 1000 : null);
  const active = t.areas.length
    ? t.areas.some((a) => overlaps(sec(a.start ?? t.start), sec(a.end ?? t.end), dep, arr))
    : overlaps(sec(t.start), sec(t.end), dep, arr);
  const lowest = t.areas.length ? t.areas.reduce((m, a) => (a.floorFt < m.floorFt ? a : m)) : null;
  const highest = t.areas.length ? t.areas.reduce((m, a) => ((a.ceilingFt ?? Infinity) > (m.ceilingFt ?? Infinity) ? a : m)) : null;
  const heights = lowest && highest
    ? `${lowest.floorFt === 0 ? 'surface' : `${ft(lowest.floorFt)} ${lowest.floorRef}`} to ${highest.ceilingFt === null ? 'no top given' : `${alt(highest.ceilingFt)}${highest.ceilingFt < HIGH_FT ? ` ${highest.ceilingRef}` : ''}`}`
    : 'altitudes not given';
  const start = sec(t.start), end = sec(t.end);
  const when = `${start && start > ctx.nowSec ? `From ${clock(start)}` : 'Active now'}${end ? ` until ${clock(end)}${end - ctx.nowSec > 36 * 3600 ? ` on ${new Date(end * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' })}` : ''}` : ', no end time given'}`;
  const under = !!lowest && ctx.cruiseFt !== null && lowest.floorFt >= ctx.cruiseFt + 1000;
  let level: HazardLevel = 'off';
  let verdictNote = '';
  if (active && t.offRouteNm === 0) {
    level = under ? 'caution' : 'fail';
    verdictNote = under ? ` Its floor is above your ${ft(ctx.cruiseFt!)} cruise: you’ll be under it, so stay below its floor.` : ' Route around it, or check that you can meet its conditions.';
  } else if (active && t.offRouteNm <= TFR_NEAR_NM) {
    level = 'caution';
    verdictNote = ' Close to your route: give it room.';
  } else if (active) {
    level = 'info';
  }
  return {
    kind: 'tfr', level, key: `tfr-${t.id}`,
    title: `${t.id.startsWith('FDC') ? t.id : `FDC ${t.id}`} ${typeLabel(t.type)} TFR`,
    detail: `${t.purpose ? `${t.purpose}. ` : ''}${cap(heights)}. ${active ? when : `Not while you fly (${when.toLowerCase()})`}. ${cap(where(t))}.${verdictNote}`,
    alongNm: t.alongNm, offRouteNm: t.offRouteNm, onCard: true,
    shapes: t.areas.map((a) => a.shape), raw: t.text ?? t.description,
  };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const TFR_TYPES: Record<string, string> = { VIP: 'VIP', SECURITY: 'security', HAZARDS: 'hazard (often fire fighting)', 'SPACE OPERATIONS': 'space launch', 'AIR SHOWS/SPORTS': 'air show / sports', SPECIAL: 'special', 'HAZARDS ': 'hazard' };
const typeLabel = (t: string) => TFR_TYPES[t.toUpperCase()] ?? t.toLowerCase();

// ---------- SIGMETs and CWAs ----------

const SIGMET_WHAT: Record<string, string> = {
  CONVECTIVE: 'thunderstorms', TURB: 'severe turbulence', ICE: 'severe icing', IFR: 'widespread IFR', 'MTN OBSCN': 'mountains obscured',
  ASH: 'volcanic ash', DUST: 'dust storm', SAND: 'sandstorm', TS: 'thunderstorms',
};

function areaHit(shape: Shape, ctx: HazardContext, width: number) {
  return ctx.path.length >= 2 ? checkPath(shape, ctx.path, width) : null;
}

function sigmetItem(s: AirSigmet, ctx: HazardContext): HazardItem | null {
  const type = (s.airSigmetType ?? '').toUpperCase();
  if (type === 'OUTLOOK') return null;
  if (type === 'AIRMET') return oldAirmetItem(s, ctx);
  const shape = shapeOf(s.coords);
  if (!shape) return null;
  const hit = areaHit(shape, ctx, MAP_NM);
  if (!hit) return null;
  const from = toSec(s.validTimeFrom), to = toSec(s.validTimeTo);
  if (to !== null && to <= ctx.nowSec) return null; // over
  const hazard = (s.hazard ?? '').toUpperCase();
  const convective = hazard === 'CONVECTIVE';
  const lo = num(s.altitudeLow1) ?? 0, hi = num(s.altitudeHi1);
  const top = ctx.cruiseFt ?? ASSUMED_TOP_FT;
  const above = lo >= HIGH_FT || lo > top + 3000;
  const active = overlaps(from, to, ctx.departSec, ctx.arriveSec);
  const level: HazardLevel = !active || above ? 'off' : hit.offRouteNm === 0 ? 'fail' : hit.offRouteNm <= SIGMET_NEAR_NM ? 'caution' : 'info';
  const name = `${convective ? 'Convective SIGMET' : 'SIGMET'}${s.seriesId ? ` ${s.seriesId}` : ''}${!convective && s.alphaChar && !s.seriesId?.startsWith(s.alphaChar) ? ` ${s.alphaChar}` : ''}`;
  const dir = num(s.movementDir), spd = num(s.movementSpd);
  const height = convective ? (hi ? `tops ${alt(hi)}` : '') : `${lo === 0 ? 'surface' : alt(lo)} to ${hi ? alt(hi) : '?'}`;
  return {
    kind: 'sigmet', level, key: `sig-${name}-${from}`,
    title: `${name}: ${SIGMET_WHAT[hazard] ?? hazard.toLowerCase()}`,
    detail: [
      height && cap(height),
      dir !== null && spd ? `moving from ${String(Math.round(dir)).padStart(3, '0')}° at ${spd} kt` : '',
      to ? `${active ? 'valid' : 'not while you fly; valid'} ${from && from > ctx.nowSec ? `from ${clock(from)} ` : ''}until ${clock(to)}` : '',
      above ? 'above your altitude' : '',
      where(hit),
    ].filter(Boolean).map((x, k) => (k === 0 ? cap(x) : x)).join(', ') + '.',
    alongNm: hit.alongNm, offRouteNm: hit.offRouteNm, onCard: hit.offRouteNm <= SIGMET_NEAR_NM, high: lo >= HIGH_FT,
    shapes: [shape], raw: s.rawAirSigmet,
  };
}

function cwaItem(c: Cwa, ctx: HazardContext): HazardItem | null {
  const shape = shapeOf(c.coords);
  if (!shape) return null;
  const from = toSec(c.validTimeFrom), to = toSec(c.validTimeTo);
  if (to !== null && to <= ctx.nowSec) return null;
  const hit = areaHit(shape, ctx, MAP_NM);
  if (!hit) return null;
  const active = overlaps(from, to, ctx.departSec, ctx.arriveSec);
  const lo = hundreds(c.base) ?? 0;
  const above = lo >= HIGH_FT || lo > (ctx.cruiseFt ?? ASSUMED_TOP_FT) + 3000;
  const level: HazardLevel = !active || above ? 'off' : hit.offRouteNm === 0 ? 'caution' : 'info';
  const hz = (c.hazard ?? '').toUpperCase();
  return {
    kind: 'cwa', level, key: `cwa-${c.cwsu}-${c.seriesId}`,
    title: `Center Weather Advisory ${c.cwsu ?? ''} ${c.seriesId ?? ''}: ${(c.qualifier ? `${c.qualifier} ` : '').toLowerCase()}${(SIGMET_WHAT[hz] ?? hz.toLowerCase()) || 'weather'}`.replace(/\s+/g, ' '),
    detail: `${to ? `${active ? 'Valid' : 'Not while you fly; valid'} until ${clock(to)}, ` : ''}${where(hit)}.`,
    alongNm: hit.alongNm, offRouteNm: hit.offRouteNm, onCard: hit.offRouteNm === 0, shapes: [shape], raw: c.rawText,
  };
}

// ---------- AIRMETs ----------

const AIRMET_WHAT: Record<string, { name: string; product: string; counts: boolean }> = {
  IFR: { name: 'IFR (ceilings below 1,000 ft or visibility below 3 miles)', product: 'SIERRA', counts: true },
  MT_OBSC: { name: 'mountains obscured', product: 'SIERRA', counts: true },
  'TURB-LO': { name: 'moderate turbulence', product: 'TANGO', counts: true },
  'TURB-HI': { name: 'moderate turbulence (high altitude)', product: 'TANGO', counts: false },
  SFC_WND: { name: 'surface winds over 30 kt', product: 'TANGO', counts: true },
  LLWS: { name: 'low-level wind shear', product: 'TANGO', counts: true },
  ICE: { name: 'moderate icing', product: 'ZULU', counts: true },
};

/** All G-AIRMET snapshots of one hazard → one line. Uses the snapshots from your departure to your arrival. */
function airmetItems(list: GAirmet[], ctx: HazardContext): HazardItem[] {
  const groups = new Map<string, { g: GAirmet; t: number }[]>();
  for (const g of list) {
    const hz = (g.hazard ?? '').toUpperCase();
    const t = toSec(g.validTime ?? null);
    if (!AIRMET_WHAT[hz] || t === null || (g.geometryType ?? 'AREA').toUpperCase() === 'LINE') continue;
    if (t < ctx.departSec - SNAPSHOT_SPAN_SEC || t > ctx.arriveSec + SNAPSHOT_SPAN_SEC) continue;
    const k = hz;
    groups.set(k, [...(groups.get(k) ?? []), { g, t }]);
  }
  const out: HazardItem[] = [];
  const mid = (ctx.departSec + ctx.arriveSec) / 2;
  const top = ctx.cruiseFt ?? ASSUMED_TOP_FT;
  for (const [hz, snaps] of groups) {
    const what = AIRMET_WHAT[hz];
    let best: { hit: NonNullable<ReturnType<typeof checkPath>>; g: GAirmet; t: number } | null = null;
    let near: { hit: NonNullable<ReturnType<typeof checkPath>>; g: GAirmet; t: number } | null = null;
    for (const s of snaps) {
      const shape = shapeOf(s.g.coords);
      const hit = shape && areaHit(shape, ctx, MAP_NM);
      if (!hit) continue;
      if (!best || hit.offRouteNm < best.hit.offRouteNm || (hit.offRouteNm === best.hit.offRouteNm && hit.alongNm < best.hit.alongNm)) best = { hit, ...s };
      if (!near || Math.abs(s.t - mid) < Math.abs(near.t - mid)) near = { hit, ...s };
    }
    if (!best || !near) continue;
    // Heights: the band of the snapshot that touches your route.
    const base = hundreds(best.g.base ?? null, best.g.fzlbase ?? undefined) ?? 0;
    const tp = hundreds(best.g.top ?? null);
    let atYou = true;
    let heightNote = '';
    if (hz === 'ICE') {
      atYou = ctx.cruiseFt === null ? base <= ASSUMED_TOP_FT : base <= ctx.cruiseFt && (tp === null || ctx.cruiseFt <= tp);
      heightNote = `${base === 0 ? 'surface' : ft(base)} to ${tp !== null ? alt(tp) : '?'}${ctx.cruiseFt !== null ? (atYou ? ', includes your cruise altitude' : ', not at your cruise altitude') : ''}`;
    } else if (hz === 'TURB-LO') {
      atYou = base <= top;
      heightNote = `${base === 0 ? 'surface' : ft(base)} to ${tp !== null ? alt(tp) : '?'}`;
    } else if (hz === 'LLWS') {
      heightNote = 'below 2,000 ft';
    }
    const onRoute = best.hit.offRouteNm === 0;
    const level: HazardLevel = !what.counts ? 'info' : !atYou ? 'off' : onRoute ? 'caution' : 'info';
    const span = [...new Set(snaps.filter((s) => { const sh = shapeOf(s.g.coords); return !!sh && !!areaHit(sh, ctx, 0); }).map((s) => s.t))];
    out.push({
      kind: 'airmet', level, key: `air-${hz}`, sub: what.product,
      title: `AIRMET ${cap(what.product.toLowerCase())}: ${what.name}`,
      detail: [
        heightNote && cap(heightNote),
        onRoute ? `${where(best.hit)}${span.length > 1 ? `, forecast for ${zTime(Math.min(...span))} to ${zTime(Math.max(...span))}` : span.length === 1 ? `, forecast for ${zTime(span[0])}` : ''}` : where(best.hit),
      ].filter(Boolean).map(cap).join('. ') + '.',
      alongNm: best.hit.alongNm, offRouteNm: best.hit.offRouteNm, onCard: onRoute, high: hz === 'TURB-HI' || base >= HIGH_FT,
      shapes: [shapeOf(near.g.coords)!],
    });
  }
  return out;
}

/** Old-style AIRMETs (outside the lower 48), from the SIGMET list. */
function oldAirmetItem(s: AirSigmet, ctx: HazardContext): HazardItem | null {
  const shape = shapeOf(s.coords);
  const hit = shape && areaHit(shape, ctx, MAP_NM);
  if (!shape || !hit) return null;
  const from = toSec(s.validTimeFrom), to = toSec(s.validTimeTo);
  if (to !== null && to <= ctx.nowSec) return null;
  const active = overlaps(from, to, ctx.departSec, ctx.arriveSec);
  const hz = (s.hazard ?? '').toUpperCase();
  const sub = /TURB|WIND|LLWS/.test(hz) ? 'TANGO' : /ICE|FZ/.test(hz) ? 'ZULU' : 'SIERRA';
  return {
    kind: 'airmet', level: active && hit.offRouteNm === 0 ? 'caution' : active ? 'info' : 'off', key: `oair-${s.seriesId}-${hz}`, sub,
    title: `AIRMET: ${(SIGMET_WHAT[hz] ?? hz.toLowerCase()).replace(/^severe /, '')}`,
    detail: `${to ? `Valid until ${clock(to)}, ` : ''}${where(hit)}.`,
    alongNm: hit.alongNm, offRouteNm: hit.offRouteNm, onCard: hit.offRouteNm === 0, shapes: [shape], raw: s.rawAirSigmet,
  };
}

/** "Freezing level 4,000–8,000 ft along your route" (information only). */
function freezingLevel(list: GAirmet[], ctx: HazardContext): HazardItem | null {
  const levels = new Set<number>();
  let best = Infinity;
  for (const g of list) {
    if ((g.hazard ?? '').toUpperCase() !== 'FZLVL') continue;
    const t = toSec(g.validTime ?? null);
    if (t === null || t < ctx.departSec - SNAPSHOT_SPAN_SEC || t > ctx.arriveSec + SNAPSHOT_SPAN_SEC) continue;
    const lv = hundreds(g.level ?? null);
    if (lv === null) continue;
    const pts = densify(linePoints(g.coords));
    const d = pts.length && ctx.path.length >= 2 ? Math.min(...pts.map((p) => distanceToPathNm(p, ctx.path))) : Infinity;
    if (d <= 25) { levels.add(lv); best = Math.min(best, d); }
  }
  if (!levels.size) return null;
  const xs = [...levels].sort((a, b) => a - b);
  const text = xs[0] === 0 && xs.length === 1 ? 'at the surface' : xs.length === 1 ? `about ${ft(xs[0])}` : `${xs[0] === 0 ? 'surface' : ft(xs[0])} to ${ft(xs[xs.length - 1])}`;
  return {
    kind: 'airmet', level: 'info', key: 'air-fzlvl', sub: 'ZULU', title: `Freezing level along your route: ${text}`,
    detail: 'Information only. In cloud or rain at or above this height, ice can form.', alongNm: 0, offRouteNm: best, onCard: true, shapes: [],
  };
}

// ---------- PIREPs ----------

/** "MOD-SEV" → severe; "LGT-MOD" → moderate; "LGT", "SMTH-LGT", "TRC" → light; "NEG" → none. */
export function intensity(v: string | undefined): 'light' | 'moderate' | 'severe' | null {
  const s = (v ?? '').toUpperCase();
  if (!s || /^NEG|^SMTH$|^NONE/.test(s)) return null;
  if (/SEV|EXTM|EXTRM/.test(s)) return 'severe';
  if (/MOD/.test(s)) return 'moderate';
  if (/LGT|LIGHT|TRC|TRACE/.test(s)) return 'light';
  return null;
}

const RANK = { light: 1, moderate: 2, severe: 3 } as const;
const worse = (a: 'light' | 'moderate' | 'severe' | null, b: 'light' | 'moderate' | 'severe' | null) => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);
const WORD = { light: 'light', moderate: 'moderate', severe: 'severe' } as const;

function pirepItem(p: Pirep, ctx: HazardContext): HazardItem | null {
  const lat = num(p.lat), lon = num(p.lon), at = toSec(p.obsTime);
  if (lat === null || lon === null || ctx.path.length < 2) return null;
  const pos = { lat, lon };
  const { offNm, alongNm } = alongPathNm(pos, ctx.path);
  if (offNm > ctx.minimums.pirepNm) return null;
  if (at !== null && ctx.nowSec - at > ctx.minimums.pirepHours * 3600) return null;
  const tb = worse(intensity(p.tbInt1), intensity(p.tbInt2));
  const ic = worse(intensity(p.icgInt1), intensity(p.icgInt2));
  const worst = worse(tb, ic);
  const altFt = (num(p.fltLvl) ?? 0) * 100;
  const high = altFt > HIGH_FT;
  const near = ctx.cruiseFt === null ? altFt <= ASSUMED_TOP_FT + PIREP_ALT_FT : Math.abs(altFt - ctx.cruiseFt) <= PIREP_ALT_FT;
  // A report describes now: for a departure more than 3 hours away it's information only.
  const soon = ctx.departSec - ctx.nowSec <= 3 * 3600;
  const urgent = /URGENT/i.test(p.pirepType ?? '') || /^\s*\S*\s*UUA\b/.test(p.rawOb ?? '');
  const level: HazardLevel = !worst || high || !near ? (worst && !high ? 'off' : 'info') : !soon ? 'info' : worst === 'severe' ? 'fail' : worst === 'moderate' ? 'caution' : 'info';
  const what = [
    tb ? `${WORD[tb]} turbulence${p.tbType1 && !/TURB/i.test(p.tbType1) ? ` (${p.tbType1.toLowerCase()})` : ''}` : '',
    ic ? `${WORD[ic]} icing` : '',
  ].filter(Boolean).join(' and ') || (p.wxString ? p.wxString : 'no turbulence or icing reported');
  const ago = at !== null ? Math.max(0, Math.round((ctx.nowSec - at) / 60)) : null;
  return {
    kind: 'pirep', level, key: `pirep-${at}-${lat}-${lon}-${altFt}`,
    title: `${urgent ? 'URGENT PIREP: ' : 'PIREP: '}${cap(what)} at ${altFt ? alt(altFt) : '? ft'}`,
    detail: `${ago !== null ? `${ago < 90 ? `${ago} min` : `${(ago / 60).toFixed(1)} h`} ago` : 'Time unknown'}${p.acType ? `, ${p.acType}` : ''}, ${offNm < 1 ? 'on your route' : `${Math.round(offNm)} NM off your route`}, ${after(alongNm)}.`,
    alongNm, offRouteNm: Math.round(offNm * 10) / 10, onCard: !!worst || offNm <= 10, high,
    shapes: [], point: pos, sub: tb && (!ic || RANK[tb] >= RANK[ic]) ? 'turbulence' : ic ? 'icing' : 'none',
    intensity: worst ?? undefined, raw: p.rawOb,
  };
}

// ---------- Everything ----------

const ORDER: Record<HazardLevel, number> = { fail: 0, caution: 1, info: 2, off: 3 };

export function hazardItems(data: HazardData, ctx: HazardContext): HazardItem[] {
  const out: HazardItem[] = [];
  for (const t of data.tfr?.tfrs ?? []) out.push(tfrItem(t, ctx));
  for (const s of data.sigmets ?? []) { const x = sigmetItem(s, ctx); if (x) out.push(x); }
  for (const c of data.cwas ?? []) { const x = cwaItem(c, ctx); if (x) out.push(x); }
  if (data.gairmets) {
    out.push(...airmetItems(data.gairmets, ctx));
    const fz = freezingLevel(data.gairmets, ctx);
    if (fz) out.push(fz);
  }
  for (const p of data.pireps ?? []) { const x = pirepItem(p, ctx); if (x) out.push(x); }
  // The same SIGMET can come twice (two issues): keep the first.
  const seen = new Set<string>();
  return out.filter((x) => (seen.has(x.key) ? false : (seen.add(x.key), true)))
    .sort((a, b) => ORDER[a.level] - ORDER[b.level] || a.alongNm - b.alongNm);
}

/** The banner's findings, and how many of the four checks (TFRs, SIGMETs, AIRMETs, PIREPs) passed. */
export function hazardChecks(data: HazardData | null, items: HazardItem[]): { checked: number; passed: number; findings: Finding[] } {
  if (!data) return { checked: 0, passed: 0, findings: [] };
  const findings: Finding[] = [];
  const groups: [string, HazardKind[], boolean][] = [
    ['TFRs', ['tfr'], !!data.tfr && data.tfr.status !== 'error'],
    ['SIGMETs', ['sigmet', 'cwa'], data.sigmets !== null],
    ['AIRMETs', ['airmet'], data.gairmets !== null],
    ['PIREPs', ['pirep'], data.pireps !== null],
  ];
  let passed = 0;
  for (const [name, kinds, ok] of groups) {
    const mine = items.filter((x) => kinds.includes(x.kind) && (x.level === 'fail' || x.level === 'caution'));
    if (!ok) {
      findings.push({
        level: 'caution',
        title: `Couldn’t check ${name} along your route`,
        detail: name === 'TFRs' ? (data.tfr?.message ?? 'TFRs couldn’t be fetched. Check tfr.faa.gov before flight') : 'aviationweather.gov didn’t answer. Check with Flight Service before flight',
      });
      continue;
    }
    for (const x of mine) findings.push({ level: x.level as 'fail' | 'caution', title: x.title, detail: x.detail });
    if (!mine.length) passed++;
  }
  if (data.tfr?.status === 'notams' && !findings.some((f) => f.title.includes('TFR'))) {
    // Only the NOTAMs to go on: worth a second look.
    findings.push({ level: 'caution', title: 'TFRs checked from NOTAMs only', detail: data.tfr.message });
  }
  return { checked: groups.length, passed, findings };
}

/** The hazards as plain lines (AI summary and History). */
export function hazardLines(data: HazardData | null, items: HazardItem[]): string[] {
  if (!data) return [];
  const shown = items.filter((x) => x.level === 'fail' || x.level === 'caution' || (x.onCard && x.level === 'info' && !x.high));
  const lines = shown.slice(0, 25).map((x) => `${x.level === 'fail' ? 'NO-GO' : x.level === 'caution' ? 'CAUTION' : 'Info'}: ${x.title}. ${x.detail}`);
  if (!lines.length) lines.push('Route hazards: no TFRs, SIGMETs, AIRMETs or significant PIREPs found along the route for the flight times.');
  if (data.tfr?.status === 'notams') lines.push(`TFR note: ${data.tfr.message}`);
  return lines;
}

// ---------- Fetching ----------

async function getList<T>(path: string): Promise<T[] | null> {
  try {
    const res = await fetch(path);
    if (res.status === 204) return [];
    if (!res.ok) return null;
    const text = await res.text();
    if (!text.trim()) return [];
    const data = JSON.parse(text);
    return Array.isArray(data) ? data : [];
  } catch {
    return null;
  }
}

const routeParam = (whole: RouteLine) => {
  const route = fitRoute(whole); // at most 14 points
  return `route=${(route.path ?? [route.from, route.to]).map((p) => `${p.lat.toFixed(4)},${p.lon.toFixed(4)}`).join(',')}&width=${route.widthNm}`;
};

export async function fetchTfrs(route: RouteLine): Promise<TfrResult | null> {
  try {
    const res = await fetch(`/api/tfrs?${routeParam(route)}`);
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      return { status: 'error', message: body.error ?? `The TFR check answered ${res.status}. Check tfr.faa.gov before flight.`, widthNm: route.widthNm, tfrs: [] };
    }
    return (await res.json()) as TfrResult;
  } catch {
    return null;
  }
}

/** Which G-AIRMET snapshots to ask for (0, 3, 6, 9, 12 hours ahead), to cover your departure to arrival. */
export function forecastHours(nowSec: number, departSec: number, arriveSec: number): number[] {
  const out: number[] = [];
  for (const f of [0, 3, 6, 9, 12]) {
    // A snapshot "f hours ahead" is for about f hours (up to 3 more) after the issue time, which is within the last 3 hours.
    const from = nowSec + (f - 3) * 3600, to = nowSec + (f + 3) * 3600;
    if (from <= arriveSec + SNAPSHOT_SPAN_SEC && to >= departSec - SNAPSHOT_SPAN_SEC) out.push(f);
  }
  return out.length ? out : [12];
}

export async function fetchHazards(route: RouteLine, nowSec: number, departSec: number, arriveSec: number, m: Pick<Minimums, 'pirepNm' | 'pirepHours'>): Promise<HazardData> {
  const path = route.path ?? [route.from, route.to];
  const b = pathBox(path, Math.max(m.pirepNm, 1));
  const bbox = [b.minLat, b.minLon, b.maxLat, b.maxLon].map((n) => n.toFixed(2)).join(',');
  const hours = forecastHours(nowSec, departSec, arriveSec);
  const [tfr, sigmets, cwas, pireps, ...g] = await Promise.all([
    fetchTfrs(route),
    getList<AirSigmet>('/api/data/airsigmet?format=json'),
    getList<Cwa>('/api/data/cwa?format=json'),
    getList<Pirep>(`/api/data/pirep?format=json&bbox=${bbox}&age=${Math.max(1, Math.ceil(m.pirepHours))}`),
    ...hours.map((f) => getList<GAirmet>(`/api/data/gairmet?format=json&fore=${f}`)),
  ]);
  const gairmets = g.every((x) => x === null) ? null : g.flatMap((x) => x ?? []);
  return { tfr, sigmets, cwas, pireps, gairmets };
}
