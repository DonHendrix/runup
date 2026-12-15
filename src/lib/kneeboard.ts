// The kneeboard printout: the briefing boiled down to short lines for a 5.5 × 8.5 in page.
// Everything here is already worked out by the briefing; this only picks and shortens.
import type { AirportPerf } from '../components/PerfCard';
import type { BriefAircraftChoice } from '../components/BriefAircraft';
import type { RouteFuel } from '../components/RouteFuelCard';
import type { AltResult } from './alternates';
import { fieldElevationFt, type Metar, type StationData } from './api';
import type { NotamResult } from './apiTypes';
import { flightCategory } from './category';
import { runwayWinds } from './crosswind';
import { ceilingFt, hPaToInHg, parseVisibility, zTime } from './decode';
import { densityAltitude } from './densityAltitude';
import { hm } from './flightPlan';
import { airportFreqs, type Freq, type FreqData } from './frequencies';
import { categorize, plainText, sortNotams, type NotamCategory } from './notamPlain';
import type { TripRow } from './tafWindow';
import { vaAt } from './va';
import type { Level, Verdict } from './verdict';
import { isOutage, type NearNavaid } from './route';

/** At most this many NOTAMs, so the page doesn't spill over. */
export const KB_NOTAMS = 6;
export const KB_ALTERNATES = 3;
export const KB_REASONS = 3;
/** Nav log rows that fit on the page. */
export const KB_LEGS = 8;
/** Longer NOTAMs are cut to this many characters. */
const NOTAM_CHARS = 110;

/** The NOTAM kinds worth a line on the kneeboard. */
const KEEP: NotamCategory[] = ['Airport closed', 'Runway closed', 'Runway', 'Lighting', 'Tower', 'Airspace', 'Approach'];

export interface KbAirport {
  role: 'Departure' | 'Destination';
  icao: string;
  name: string;
  /** "Elev 6 ft · DA 1,240 ft" */
  field: string;
  raw: string;
  /** "VFR · 200° 12G18 · 10 SM · BKN035 · 22/14 · A30.02" */
  metar: string;
  /** The forecast at your departure / arrival time. */
  forecast: string[];
  /** "Rwy 18: 8 kt head, 5 kt cross from the right" */
  wind: string;
  /** "Takeoff 1,450 ft over 50 ft / 5,000 ft ✓" */
  perf: string | null;
  /** [label, MHz] from Runup's list; empty = write them in. */
  freqs: Freq[];
}

export interface Kneeboard {
  title: string;
  /** "N103RU · Cessna 182T · Thu 23 Oct" */
  sub: string;
  times: string;
  level: Level;
  reasons: string[];
  airports: KbAirport[];
  route: [string, string][];
  /** With waypoints: one row per leg (leg, course, distance, heading, GS, time, fuel); the ATA column is left blank to write in. */
  navlog: { rows: string[][]; more: number; altitude: string } | null;
  wb: [string, string][];
  alternates: string[];
  notams: string[];
  footer: string;
}

const n0 = (n: number) => Math.round(n).toLocaleString('en-US');
const deg = (n: number) => `${String(Math.round(((n % 360) + 360) % 360) || 360).padStart(3, '0')}°`;

/** "200° 12G18", "VRB 05", "Calm". Direction in degrees true, as the METAR gives it. */
export function shortWind(m: Pick<Metar, 'wdir' | 'wspd' | 'wgst'>): string {
  if (m.wspd === null) return 'Wind ?';
  if (m.wspd === 0) return 'Calm';
  const g = m.wgst ? `G${m.wgst}` : '';
  return `${m.wdir === 'VRB' || m.wdir === null ? 'VRB' : deg(m.wdir)} ${String(m.wspd).padStart(2, '0')}${g}`;
}

/** The METAR as one short line. */
export function shortMetar(m: Metar): string {
  const vis = parseVisibility(m.visib);
  const parts = [
    flightCategory(ceilingFt(m.clouds ?? [], m.vertVis), vis),
    shortWind(m),
    vis === null ? 'Vis ?' : `${typeof m.visib === 'string' && m.visib.endsWith('+') ? `${vis}+` : vis} SM`,
  ];
  if (m.wxString) parts.push(m.wxString);
  const clouds = (m.clouds ?? []).map((c) => (c.base === null ? c.cover : `${c.cover}${String(Math.round(c.base / 100)).padStart(3, '0')}`));
  if (m.vertVis) clouds.push(`VV${String(Math.round(m.vertVis / 100)).padStart(3, '0')}`);
  parts.push(clouds.length ? clouds.join(' ') : 'Sky clear');
  if (m.temp !== null) parts.push(`${Math.round(m.temp)}/${m.dewp === null ? '?' : Math.round(m.dewp)}`);
  if (m.altim) parts.push(`A${hPaToInHg(m.altim).toFixed(2)}`);
  return parts.join(' · ');
}

function fieldLine(s: StationData): string {
  const elev = fieldElevationFt(s);
  if (elev === null) return '';
  const m = s.metar;
  const da = m && m.temp !== null && m.altim ? densityAltitude(elev, m.temp, hPaToInHg(m.altim)).densityAltitude : null;
  return `Elev ${n0(elev)} ft${da !== null ? ` · DA ${n0(da)} ft` : ''}`;
}

function windLine(s: StationData, variation: number): string {
  const m = s.metar;
  if (!m) return 'No METAR';
  const w = runwayWinds(m.wdir, m.wspd, m.wgst, s.airport?.runways, variation);
  const b = w.best;
  if (!b) return w.note;
  const head = b.headwind >= 0 ? `${Math.round(b.headwind)} kt head` : `${Math.round(-b.headwind)} kt tail`;
  const x = Math.round(b.gustCrosswind ?? b.crosswind);
  return `Best rwy ${b.runway}: ${head}, ${x} kt cross${b.from === 'none' ? '' : ` from the ${b.from}`}${b.gustCrosswind !== null ? ' (gusts)' : ''}`;
}

function perfLine(a: AirportPerf | undefined): string | null {
  if (!a) return null;
  const what = a.phase === 'takeoff' ? 'Takeoff' : 'Landing';
  if (a.missing || !a.best) return a.missing?.startsWith('No ') ? null : `${what}: not checked`;
  const b = a.best;
  const need = b.result.totalReq ?? b.result.rollReq;
  const mark = b.status === 'ok' ? '✓' : b.status === 'caution' ? 'CAUTION' : 'NO-GO';
  if (b.result.outside) return `${what} rwy ${b.runway}: outside the POH table, NO-GO`;
  return `${what} rwy ${b.runway}: ${need === null ? '?' : n0(need)} ft${b.result.totalReq !== null ? ' over 50 ft' : ''} / ${b.lengthFt === null ? '?' : n0(b.lengthFt)} ft ${mark}`;
}

function notamLines(r: NotamResult | null, navaids: NearNavaid[] = []): string[] {
  if (!r) return ['NOTAMs not loaded yet.'];
  if (r.status === 'not_connected' || r.status === 'error') return [`NOTAMs: ${r.message}`];
  const out: string[] = [];
  if (r.status === 'test') out.push('NOTAMs are FAA test data, not for flight.');
  if (r.status === 'stale') out.push('NOTAM updates have stopped; check an official source.');
  const cut = (s: string) => (s.length > NOTAM_CHARS ? `${s.slice(0, NOTAM_CHARS - 1).trimEnd()}…` : s);
  // Your waypoint navaids that are out of service come first: your plan may depend on them.
  const mine = navaids.filter((n) => n.waypoint).flatMap((n) => (r.navaids?.notams ?? []).filter((x) => x.navaid === n.id && isOutage(x.text)));
  for (const x of mine.slice(0, 2)) out.push(`Waypoint ${x.navaid}: ${cut(plainText(x.text))}`);
  const picked = sortNotams(r.notams).filter((x) => KEEP.includes(categorize(x.text)));
  const route = r.route?.notams ?? [];
  const here = picked.slice(0, Math.max(0, KB_NOTAMS - Math.min(2, mine.length) - Math.min(2, route.length)));
  const along = route.slice(0, Math.max(0, KB_NOTAMS - Math.min(2, mine.length) - here.length));
  for (const x of here) out.push(`${x.icao}: ${cut(plainText(x.text))}`);
  for (const x of along) {
    out.push(`Route, ${x.offRouteNm ? `${Math.round(x.offRouteNm)} NM ${x.direction}` : 'on the route'} at ${Math.round(x.alongNm)} NM${x.placedFrom ? ` (from ${x.placedFrom}, approx.)` : ''}: ${cut(plainText(x.text))}`);
  }
  const shown = here.length + along.length + Math.min(2, mine.length);
  const total = r.notams.length + route.length + (r.navaids?.notams.length ?? 0);
  if (!total) out.push('No NOTAMs for these airports.');
  else if (total > shown) out.push(`${total - shown} more in the app (taxiways, obstacles and the rest).`);
  return out;
}

export function kneeboard(i: {
  from: string;
  to: string;
  stations: Record<string, StationData>;
  variations: Record<string, number>;
  fetchedAt: number;
  departSec: number;
  arriveSec: number;
  arriveEstimated: boolean;
  distanceNm: number | null;
  courseTrue: number | null;
  /** Waypoints between departure and destination. */
  via?: string[];
  /** Navaids near the route (waypoint navaid outages get a NOTAM line). */
  navaids?: NearNavaid[];
  verdict: Verdict;
  tripRows: TripRow[];
  perf: AirportPerf[];
  rf: RouteFuel | null;
  choice: BriefAircraftChoice | null;
  alternates: { passing: AltResult[] } | null;
  notams: NotamResult | null;
  /** Airport frequencies (src/lib/frequencies.ts); null = not loaded. */
  freqs?: FreqData | null;
  /** With fuel stops: one line per flight and per stop, in place of the single fuel plan. */
  stopsRoute?: [string, string][];
}): Kneeboard {
  const local = i.from === i.to;
  const ids = local ? [i.from] : [i.from, i.to];
  const p = i.choice?.profile;
  const date = new Date(i.departSec * 1000).toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const reasons = [...i.verdict.findings].sort((a, b) => (a.level === b.level ? 0 : a.level === 'fail' ? -1 : 1)).slice(0, KB_REASONS).map((f) => f.title);
  if (i.verdict.findings.length > KB_REASONS) reasons.push(`+${i.verdict.findings.length - KB_REASONS} more in the app`);

  const airports: KbAirport[] = ids.map((icao, k) => {
    const s = i.stations[icao] ?? {};
    const row = i.tripRows.find((r) => r.icao === icao && r.label === (k === 0 && !local ? 'departure' : 'arrival')) ?? i.tripRows[k];
    const forecast = row
      ? [`At ${row.label} ${zTime(row.at)}: ${row.category ?? 'unknown'}`, ...row.lines.map((l) => `${l.temporary ? '  ' : ''}${l.text}`), ...(row.trend ? [row.trend] : [])]
      : [];
    return {
      role: k === 0 ? 'Departure' : 'Destination',
      icao,
      name: s.metar?.name ?? s.airport?.name ?? '',
      field: fieldLine(s),
      raw: s.metar?.rawOb ?? 'No METAR',
      metar: s.metar ? shortMetar(s.metar) : 'No current weather',
      forecast,
      wind: windLine(s, i.variations[icao] ?? 0),
      perf: perfLine(i.perf.find((a) => a.icao === icao && a.phase === (k === 0 ? 'takeoff' : 'landing'))),
      freqs: airportFreqs(i.freqs ?? null, icao),
    };
  });
  // A local flight: one airport, so put the landing check on it too.
  if (local && airports[0]) {
    const ldg = perfLine(i.perf.find((a) => a.phase === 'landing'));
    if (ldg) airports[0].perf = [airports[0].perf, ldg].filter(Boolean).join(' · ');
  }

  const via = local ? [] : i.via ?? [];
  const route: [string, string][] = [];
  const c = i.rf?.plan?.chosen;
  const legs = c && c.option.legs.length > 1 && !i.stopsRoute?.length ? c.option.legs : null;
  if (!local && i.stopsRoute?.length && i.distanceNm !== null) {
    const n = i.stopsRoute.filter(([k]) => k.startsWith('Stop ')).length;
    route.push(['Distance', `${n0(i.distanceNm)} NM with ${n} fuel stop${n === 1 ? '' : 's'}`]);
  } else if (!local && via.length && i.distanceNm !== null) {
    route.push(['Distance', `${n0(i.distanceNm)} NM along ${via.length + 1} legs (nav log on the right)`]);
  } else if (!local && i.distanceNm !== null && i.courseTrue !== null) {
    const mag = i.rf?.plan?.courseMag ?? null;
    route.push(['Distance', `${n0(i.distanceNm)} NM`], ['Course', `${deg(i.courseTrue)} T${mag !== null ? ` · ${deg(mag)} M` : ''}`]);
  }
  if (i.stopsRoute?.length) {
    route.push(...i.stopsRoute);
  } else if (c && i.rf?.power) {
    const o = c.option;
    const pw = i.rf.power;
    route.push(
      ['Altitude', `${n0(o.altitude)} ft`],
      ['Power', `${pw.rpm ?? '?'} RPM${pw.mp !== null ? ` · ${pw.mp} in MP` : ''}`],
      ['TAS / GS', `${Math.round(o.tas)} / ${Math.round(o.tri.gs)} kt`],
    );
    if (!legs) route.push(['Heading', `${deg(i.rf.plan!.courseMag + o.tri.wca)} M`]);
    if (o.wind) route.push([legs ? 'Wind (avg)' : 'Wind aloft', `${deg(o.wind.dir)} T @ ${o.wind.spd} kt · ${Math.round(o.wind.temp)}°C`]);
    route.push(
      ['Time en route', hm(o.timeMin)],
      ['Fuel', `${c.onBoard.toFixed(1)} on board · taxi ${c.taxi.toFixed(1)} · trip ${Math.max(0, o.tripGal).toFixed(1)} gal`],
      ['At landing', `${c.landing.toFixed(1)} gal (${Math.round(c.landingMin)} min) ${c.status === 'ok' ? '✓' : c.status === 'caution' ? 'CAUTION' : 'NO-GO'}`],
    );
  } else if (!local) {
    route.push(['Fuel plan', i.rf?.plan?.missing ?? i.rf?.missing ?? 'No fuel plan (pick an aircraft with climb and cruise tables)']);
  }

  const navlog = legs
    ? {
        altitude: `${n0(c!.option.altitude)} ft`,
        rows: legs.slice(0, KB_LEGS).map((l) => [
          `${l.from}–${l.to}${l.vfrOk ? '' : ' ⚠'}`, `${deg(l.courseMag)}`, n0(l.distNm), `${deg(l.headingMag)}`,
          String(Math.round(l.tri.gs)), hm(l.timeMin), l.fuelGal.toFixed(1),
        ]),
        more: Math.max(0, legs.length - KB_LEGS),
      }
    : null;

  const wb: [string, string][] = [];
  if (i.choice && p) {
    const r = i.choice.result;
    const va = vaAt(r.takeoff.weight, p).va;
    wb.push(
      ['Takeoff', `${n0(r.takeoff.weight)} lb · CG ${r.takeoff.cg.toFixed(1)} in`],
      ['Landing', `${n0(r.landing.weight)} lb · CG ${r.landing.cg.toFixed(1)} in`],
      ['Limits', r.ok ? 'In limits ✓' : `NO-GO: ${r.problems.filter((x) => x.level === 'fail').map((x) => x.text).join('; ')}`],
    );
    if (va !== null) wb.push(['Va', `${Math.round(va)} KIAS at takeoff weight`]);
  }

  const alternates = (i.alternates?.passing ?? []).slice(0, KB_ALTERNATES).map((a) =>
    `${a.icao} ${Math.round(a.distNm)} NM ${a.direction} · ${a.category ?? '?'}${a.runway ? ` · rwy ${a.runway}` : ''}${a.longestFt ? ` ${n0(a.longestFt)} ft` : ''}${a.fuelLeftGal !== null ? ` · ${a.fuelLeftGal.toFixed(1)} gal left` : ''}`);

  return {
    title: local ? `${i.from} local` : [i.from, ...via, i.to].join(' → '),
    sub: [p?.tailNumber, p?.makeModel, date].filter(Boolean).join(' · '),
    times: local
      ? `Depart ${zTime(i.departSec)}`
      : `Depart ${zTime(i.departSec)} · Arrive ${i.arriveEstimated ? 'about ' : ''}${zTime(i.arriveSec)}`,
    level: i.verdict.level,
    reasons,
    airports,
    route,
    navlog,
    wb,
    alternates,
    notams: notamLines(i.notams, i.navaids),
    footer: `Weather fetched ${zTime(i.fetchedAt)}${i.notams?.asOf ? ` · NOTAMs as of ${zTime(Date.parse(i.notams.asOf) / 1000)}` : ''}. Planning only: get an official briefing before flight.`,
  };
}
