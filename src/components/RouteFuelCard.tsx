// "Route & fuel" on the briefing: winds aloft at each VFR altitude, the suggested
// altitude, and the fuel plan from the POH climb and cruise tables.
import { useEffect, useState } from 'react';
import { fieldElevationFt, position, type StationData } from '../lib/api';
import { hPaToInHg } from '../lib/decode';
import { densityAltitude } from '../lib/densityAltitude';
import { hm, planFlight, TIE_MIN, type FlightPlan, type PlanInput, type PlanLeg } from '../lib/flightPlan';
import type { PickOutcome } from '../lib/altitudePick';
import type { AltitudePick } from '../lib/userSettings';
import { cruiseHasMp, cruiseMps, cruiseRpms, type Performance } from '../lib/performance';
import { courseTrue, distanceNm } from '../lib/geo';
import { modelVariation } from '../lib/magvar';
import { legsOf, type Waypoint } from '../lib/route';
import type { Minimums } from '../lib/minimums';
import { fbPoints, fetchFbForecasts, forecastFor, routeWinds, type FbForecast, type RouteWinds } from '../lib/windsAloft';
import type { LatLon } from '../lib/geo';
import type { BriefAircraftChoice } from './BriefAircraft';

export interface WindsState {
  status: 'loading' | 'ready' | 'failed';
  forecasts: FbForecast[];
  points: Record<string, LatLon>;
  /** The briefing these winds are for (its fetchedAt). */
  at: number;
}

/** Gets the FB forecasts and where their places are, once per briefing. */
export function useWindsAloft(fetchedAt: number | null): WindsState | null {
  const [state, setState] = useState<WindsState | null>(null);
  useEffect(() => {
    if (fetchedAt === null) { setState(null); return; }
    let live = true;
    setState({ status: 'loading', forecasts: [], points: {}, at: fetchedAt });
    (async () => {
      const forecasts = await fetchFbForecasts(fetchedAt);
      const ids = [...new Set(forecasts.flatMap((f) => Object.keys(f.stations)))];
      const points = ids.length ? await fbPoints(ids) : {};
      if (live) setState({ status: forecasts.length && Object.keys(points).length ? 'ready' : 'failed', forecasts, points, at: fetchedAt });
    })().catch(() => { if (live) setState({ status: 'failed', forecasts: [], points: {}, at: fetchedAt }); });
    return () => { live = false; };
  }, [fetchedAt]);
  return state;
}

export interface RouteFuel {
  plan: FlightPlan | null;
  winds: RouteWinds | null;
  departSec: number;
  /** Why there's no plan at all (no aircraft, no weather…). */
  missing: string | null;
  /** The whole route (with waypoints, along the legs). */
  distanceNm: number;
  /** Straight from departure to destination. */
  directNm: number;
  /** Departure, waypoints, destination: the ids in order. */
  points: string[];
  /** The aircraft's cruise table and its usual setting, for the power setting boxes. */
  perf: Performance | null;
  /** The setting used: yours from the briefing, else the aircraft's usual one. */
  power: PowerSetting | null;
  /** The plan's inputs, to try other power settings. */
  input: PlanInput | null;
  /** No weather report at the departure (a fuel stop): the climb uses a standard day. */
  standardDay: boolean;
}

export interface PowerSetting {
  rpm: number | null;
  /** Manifold pressure, constant-speed propeller only. */
  mp: number | null;
}

export interface PowerOption {
  rpm: number;
  mp: number | null;
  plan: FlightPlan;
}

/** The best altitude at every RPM (and MP) in the cruise table, quickest (or least fuel) first. */
export function comparePower(rf: RouteFuel, by: 'time' | 'fuel' = 'time'): PowerOption[] {
  if (!rf.input || !rf.perf?.cruise) return [];
  const t = rf.perf.cruise;
  const out: PowerOption[] = [];
  for (const rpm of cruiseRpms(t)) {
    for (const mp of cruiseHasMp(t) ? cruiseMps(t, rpm) : [null]) {
      const plan = planFlight({ ...rf.input, perf: { ...rf.perf, cruiseRpm: rpm, cruiseMp: mp } }, null);
      if (plan.chosen) out.push({ rpm, mp, plan });
    }
  }
  const key = (o: PowerOption) => (by === 'fuel' ? o.plan.chosen!.option.tripGal : o.plan.chosen!.option.timeMin);
  return out.sort((a, b) => key(a) - key(b));
}

/** Everything the card and the banner need. */
export function routeFuel(args: {
  choice: BriefAircraftChoice | null;
  from: string; to: string;
  stations: Record<string, StationData>;
  variation: number;
  windsState: WindsState | null;
  departSec: number;
  minimums: Minimums;
  chosenAltitude: number | null;
  /** Your power setting on the briefing; null = the aircraft's usual one. */
  power: PowerSetting | null;
  /** What the suggested altitude is: quickest or least fuel. */
  pickBy?: 'time' | 'fuel';
  /** Waypoints between departure and destination, in order. */
  via?: Waypoint[];
  /** Departing from a fuel stop with no weather report: use a standard day (15 °C at sea level, 29.92) for the climb. */
  standardDay?: boolean;
}): RouteFuel {
  const { choice, stations, departSec } = args;
  const via = args.via ?? [];
  const dep = stations[args.from] ?? {};
  const dest = stations[args.to] ?? {};
  const a = position(dep), b = position(dest);
  const points = [args.from, ...via.map((w) => w.id), args.to];
  const base: RouteFuel = { plan: null, winds: null, departSec, missing: null, distanceNm: 0, directNm: 0, points, perf: null, power: null, input: null, standardDay: false };
  if (!a || !b) return { ...base, missing: 'Airport positions not known.' };
  const path = [a, ...via.map((w) => w.pos), b];
  const legList = legsOf(points.map((id, k) => ({ id, pos: path[k] })));
  const direct = distanceNm(a, b);
  const dist = via.length ? legList.reduce((t, l) => t + l.distanceNm, 0) : direct;
  base.distanceNm = dist;
  base.directNm = direct;
  const f = args.windsState ? forecastFor(args.windsState.forecasts, departSec) : null;
  const pts = args.windsState?.points ?? {};
  const winds = f ? routeWinds(f, pts, path[0], path[1], ...path.slice(2)) : null;
  // Each leg: its own course, variation and winds aloft.
  const legs: PlanLeg[] | undefined = via.length
    ? legList.map((l, k) => ({
        ...l,
        variation: k === 0 ? args.variation : modelVariation(l.a.lat, l.a.lon),
        winds: f ? routeWinds(f, pts, l.a, l.b) : null,
      }))
    : undefined;
  if (!choice) return { ...base, winds, missing: 'Pick an aircraft and loading above to see the fuel plan.' };
  const depElev = fieldElevationFt(dep);
  const destElev = fieldElevationFt(dest);
  const reported = dep.metar && dep.metar.temp !== null && dep.metar.altim ? { temp: dep.metar.temp, altim: dep.metar.altim } : null;
  const std = !reported && !!args.standardDay && depElev !== null;
  const m = reported ?? (std ? { temp: Math.round(15 - (2 * depElev!) / 1000), altim: 1013.25 } : null);
  if (!m || depElev === null || destElev === null) {
    return { ...base, winds, missing: `${args.from}: no temperature, altimeter or elevation, so climb can’t be worked out.` };
  }
  base.standardDay = std;
  const pa = densityAltitude(depElev, m.temp, hPaToInHg(m.altim)).pressureAltitude;
  const { profile, loading, result } = choice;
  const own = profile.performance;
  const power: PowerSetting = args.power ?? { rpm: own.cruiseRpm ?? null, mp: own.cruiseMp ?? null };
  const input: PlanInput = {
    perf: { ...own, cruiseRpm: power.rpm, cruiseMp: power.mp }, from: a, to: b, distanceNm: dist, courseTrue: courseTrue(a, b), variation: args.variation,
    depElevFt: depElev, destElevFt: destElev, depPa: pa, depTempC: m.temp,
    takeoffWeight: result.takeoff.weight,
    fuelOnBoardGal: profile.fuelTanks.reduce((s, t) => s + (loading.fuelGal[t.id] ?? 0), 0),
    loadingTaxiGal: loading.taxiGal,
    winds, reserveMin: args.minimums.fuelReserveMin, maxAltitudeFt: args.minimums.maxCruiseAltFt, departSec, pickBy: args.pickBy ?? 'time',
    legs,
  };
  const plan = planFlight(input, args.chosenAltitude);
  return { ...base, plan, winds, perf: own, power, input };
}

const fmt = (n: number, d = 0) => n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });
const deg = (n: number) => `${String(Math.round(n) % 360).padStart(3, '0')}°`;
const zulu = (sec: number) => `${new Date(sec * 1000).toISOString().slice(11, 13)}Z`;
const CHIP = { ok: ['c-go', 'GO'], caution: ['c-ca', 'CAUTION'], fail: ['c-ng', 'NO-GO'] } as const;

/** "2026-10-22T14:30" in this browser's time zone. */
export const localInput = (sec: number) => {
  const d = new Date(sec * 1000);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
};

/** RPM (and MP) for this briefing, and a comparison of every setting in the cruise table. */
function PowerBoxes({ rf, by, aiId, onPower, onAltitude }: { rf: RouteFuel; by: 'time' | 'fuel'; aiId: string | null; onPower: (p: PowerSetting | null) => void; onAltitude: (alt: number | null) => void }) {
  const t = rf.perf!.cruise!;
  const p = rf.power ?? { rpm: null, mp: null };
  const hasMp = cruiseHasMp(t);
  const rpms = cruiseRpms(t);
  const mps = cruiseMps(t, p.rpm);
  const usual = { rpm: rf.perf!.cruiseRpm ?? null, mp: rf.perf!.cruiseMp ?? null };
  const isUsual = p.rpm === usual.rpm && (!hasMp || p.mp === usual.mp);
  const label = (x: { rpm: number | null; mp: number | null }) => (x.rpm === null ? 'none set' : `${x.rpm} RPM${hasMp && x.mp !== null ? `, ${x.mp} in` : ''}`);
  const toNum = (v: string) => (v === '' ? null : Number(v));
  const [open, setOpen] = useState(false);
  const list = open ? comparePower(rf, by) : [];
  const pick = (next: PowerSetting) => {
    onAltitude(null);
    onPower(next);
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div className="fld" style={{ maxWidth: 170 }}>
          <label className="fld-l" htmlFor="pw-rpm">Cruise RPM</label>
          <select id="pw-rpm" className="inp" value={p.rpm ?? ''} style={{ minHeight: 44, fontSize: 16 }}
            onChange={(e) => {
              const rpm = toNum(e.target.value);
              const list = cruiseMps(t, rpm);
              pick({ rpm, mp: hasMp ? (p.mp !== null && list.includes(p.mp) ? p.mp : list[0] ?? null) : null });
            }}>
            <option value="">Pick one</option>
            {rpms.map((r) => <option key={r} value={r}>{r} RPM</option>)}
          </select>
        </div>
        {hasMp && (
          <div className="fld" style={{ maxWidth: 170 }}>
            <label className="fld-l" htmlFor="pw-mp">Manifold pressure</label>
            <select id="pw-mp" className="inp" value={p.mp ?? ''} disabled={!mps.length} style={{ minHeight: 44, fontSize: 16 }} onChange={(e) => pick({ rpm: p.rpm, mp: toNum(e.target.value) })}>
              <option value="">{mps.length ? 'Pick one' : 'Pick the RPM first'}</option>
              {mps.map((m) => <option key={m} value={m}>{m} in. Hg</option>)}
            </select>
          </div>
        )}
        {!isUsual && <button type="button" className="btn btn-g btn-sm" onClick={() => pick(usual)}>Back to usual ({label(usual)})</button>}
        <span className="t-sm mut" style={{ flex: '1 1 200px' }}>
          {isUsual ? `The aircraft’s usual setting. Change it here to try others; the aircraft isn’t changed.` : 'Just for this briefing; the aircraft’s usual setting isn’t changed.'}
          {hasMp ? ' Where the engine can’t make this MP, full throttle is used.' : ''}
        </span>
      </div>
      <details onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
        <summary>Compare power settings</summary>
        {open && !list.length && <p className="t-sm mut">No power setting works for this route (see the card for why).</p>}
        {list.length > 0 && (
          <div className="tbl-wrap">
            <table className="tbl num" style={{ fontSize: 14 }}>
              <thead><tr><th>Setting</th><th className="r">Best alt</th><th className="r">Time</th><th className="r">Fuel</th><th className="r">Left</th></tr></thead>
              <tbody>
                {list.map((o) => {
                  const c = o.plan.chosen!;
                  const on = o.rpm === p.rpm && o.mp === p.mp;
                  const isAi = aiId !== null && aiId.split('/').slice(1).join('/') === `${o.rpm}${o.mp !== null ? `/${o.mp}` : ''}`;
                  return (
                    <tr key={`${o.rpm}/${o.mp}`} className={on ? 'shown' : ''} onClick={() => pick({ rpm: o.rpm, mp: o.mp })} style={{ cursor: 'pointer' }}>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <button type="button" className="rw-pick" aria-pressed={on} onClick={(e) => { e.stopPropagation(); pick({ rpm: o.rpm, mp: o.mp }); }}>{label(o)}</button>
                        {isAi && <span className="ai" style={{ marginLeft: 6 }}>AI</span>}
                      </td>
                      <td className="r">{fmt(c.option.altitude)}</td>
                      <td className="r">{hm(c.option.timeMin)}</td>
                      <td className="r">{fmt(c.option.tripGal, 1)}</td>
                      <td className={`r ${CHIP[c.status][0]}`}>{fmt(c.landing, 1)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {list.length > 0 && <p className="t-sm mut">Each setting at its own {by === 'fuel' ? 'least-fuel altitude, least fuel' : 'quickest altitude, quickest'} first.{aiId ? ' AI = the setting Claude picked (it may pick a different altitude than shown here).' : ''} Fuel = climb + cruise (gal); Left = fuel at landing (gal), coloured by your reserve. Tap one to use it.</p>}
      </details>
    </div>
  );
}

/** Claude's altitude pick, as the card shows it. */
export type AiPickView =
  | { status: 'waiting' }
  /** The AI summary is unavailable, or it gave no usable pick. */
  | { status: 'none'; why: string }
  /** applied = false: you changed the altitude or power since. */
  | { status: 'checked'; outcome: PickOutcome; applied: boolean };

const MODES: { id: AltitudePick; label: string }[] = [
  { id: 'time', label: 'Quickest time' },
  { id: 'fuel', label: 'Least fuel' },
  { id: 'ai', label: 'AI recommendation' },
];

const settingText = (rpm: number, mp: number | null) => `${rpm} RPM${mp !== null ? `, ${mp} in` : ''}`;

/** The headline: what's suggested, and why. */
function Suggestion({ p, mode, aiPick, onBackToAi }: { p: FlightPlan; mode: AltitudePick; aiPick: AiPickView | null; onBackToAi: () => void }) {
  const cmp = p.quickest && p.leastFuel && (p.quickest === p.leastFuel ? (
    <span className="t-sm mut" style={{ display: 'block' }}>
      At this power, <span className="num">{fmt(p.quickest.altitude)} ft</span> is both the quickest-time and the least-fuel pick ({hm(p.quickest.timeMin)}, {fmt(p.quickest.tripGal, 1)} gal).
    </span>
  ) : (
    <span className="t-sm mut" style={{ display: 'block' }}>
      At this power, quickest-time pick <span className="num">{fmt(p.quickest.altitude)} ft</span> ({hm(p.quickest.timeMin)}, {fmt(p.quickest.tripGal, 1)} gal) · least-fuel pick <span className="num">{fmt(p.leastFuel.altitude)} ft</span> ({hm(p.leastFuel.timeMin)}, {fmt(p.leastFuel.tripGal, 1)} gal)
    </span>
  ));
  const vfr = ` · VFR ${p.eastbound ? 'eastbound: odd thousands + 500' : 'westbound: even thousands + 500'}`;
  if (mode !== 'ai') {
    if (!p.best) return null;
    return (
      <div>
        <p style={{ fontSize: 17 }}>
          <b>Suggested altitude: <span className="num">{fmt(p.best.altitude)} ft</span></b>
          <span className="t-sm mut"> · {mode === 'fuel' ? 'least fuel' : `shortest time (within ${TIE_MIN} min, the least fuel)`}{vfr}</span>
        </p>
        {cmp}
      </div>
    );
  }
  const fallback = p.quickest ? <> Using quickest time for now: <span className="num">{fmt(p.quickest.altitude)} ft</span>.</> : null;
  let body;
  if (!aiPick || aiPick.status === 'waiting') {
    body = <p className="t-sm mut">Waiting for Claude’s pick (it comes with the AI summary).{fallback}</p>;
  } else if (aiPick.status === 'none') {
    body = <p className="t-sm c-ca">AI pick not available: {aiPick.why}.{fallback}</p>;
  } else if (aiPick.outcome.status === 'not-found') {
    body = <p className="t-sm c-ca">Claude’s pick isn’t on the list any more (the departure time, loading or settings changed). Hit Refresh briefing for a new one.{fallback}</p>;
  } else {
    const o = aiPick.outcome;
    body = (
      <>
        <p style={{ fontSize: 17 }}>
          <b>AI recommendation: <span className="num">{fmt(o.pick.option.altitude)} ft at {settingText(o.pick.rpm, o.pick.mp)}</span></b>
          <span className="ai" style={{ marginLeft: 8 }}>AI</span>
        </p>
        {o.status === 'replaced'
          ? <p className="t-sm c-ca">Claude picked {fmt(o.aiPick.option.altitude)} ft at {settingText(o.aiPick.rpm, o.aiPick.mp)} ({o.reason}), but that cuts into your fuel reserve. The app is using the quickest option that keeps your reserve instead.</p>
          : <p className="t-sm">{o.reason}</p>}
        {!aiPick.applied && (
          <p className="t-sm mut">
            You changed the altitude or power, so the card shows your choice.{' '}
            <button type="button" className="btn btn-g btn-sm" onClick={onBackToAi}>Back to AI pick</button>
          </p>
        )}
        <p className="t-sm mut">Claude chose from the app’s own list; the app worked out every number and the fuel check.</p>
      </>
    );
  }
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>{body}{cmp}</div>;
}

function Line({ label, amount, note, strong, bad }: { label: string; amount: string; note?: string; strong?: boolean; bad?: boolean }) {
  return (
    <tr>
      <td style={{ fontWeight: strong ? 700 : undefined }}>
        {label}
        {note && <span className="t-sm mut" style={{ display: 'block', fontFamily: 'inherit' }}>{note}</span>}
      </td>
      <td className={`r ${bad ? 'c-ng' : ''}`} style={{ fontWeight: strong ? 700 : undefined, whiteSpace: 'nowrap', verticalAlign: 'top' }}>{amount}</td>
    </tr>
  );
}

function Steps({ steps, edges }: { steps: string[]; edges: string[] }) {
  return (
    <div className="perf-steps num">
      {edges.map((e) => <span key={e} className="c-ca">{e}</span>)}
      {steps.map((s, i) => (s.startsWith('—') ? <span key={i} className="h">{s.replace(/—/g, '').trim()}</span> : <span key={i}>{s}</span>))}
    </div>
  );
}

/** Leg by leg at the chosen altitude: course, wind, heading, ground speed, time and fuel. */
function LegTable({ o }: { o: FlightPlan['options'][number] }) {
  const bad = o.legs.filter((l) => !l.vfrOk);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      <span style={{ fontWeight: 700 }}>Legs at <span className="num">{fmt(o.altitude)} ft</span></span>
      <div className="tbl-wrap">
        <table className="tbl num" style={{ fontSize: 14 }}>
          <thead>
            <tr><th>Leg</th><th className="r">Course</th><th className="r">Dist</th><th>Wind</th><th className="r">Hdg</th><th className="r">GS</th><th className="r">Time</th><th className="r">Fuel</th></tr>
          </thead>
          <tbody>
            {o.legs.map((l) => (
              <tr key={`${l.from}-${l.to}`} className={l.vfrOk ? '' : 'c-ca'}>
                <td style={{ whiteSpace: 'nowrap', fontWeight: 700 }}>{l.from} → {l.to}{!l.vfrOk && <span title="Wrong VFR altitude for this direction" style={{ marginLeft: 4 }}>⚠</span>}</td>
                <td className="r">{deg(l.courseMag)}M</td>
                <td className="r">{fmt(l.distNm)}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{l.wind ? `${deg(l.wind.dir)}/${l.wind.spd}` : '—'}</td>
                <td className="r">{deg(l.headingMag)}</td>
                <td className="r">{fmt(l.tri.gs)}</td>
                <td className="r">{hm(l.timeMin)}</td>
                <td className="r" style={{ whiteSpace: 'nowrap' }}>{fmt(l.fuelGal, 1)}{l.climb.distNm > 0 ? <span className="t-sm mut" style={{ display: 'block' }}>incl. climb</span> : null}</td>
              </tr>
            ))}
            <tr>
              <td style={{ fontWeight: 700 }}>Total</td><td /><td className="r" style={{ fontWeight: 700 }}>{fmt(o.legs.reduce((t, l) => t + l.distNm, 0))}</td><td /><td /><td />
              <td className="r" style={{ fontWeight: 700 }}>{hm(o.timeMin)}</td><td className="r" style={{ fontWeight: 700 }}>{fmt(o.tripGal, 1)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      {bad.map((l) => (
        <p key={`${l.from}-${l.to}`} className="t-sm c-ca" style={{ fontWeight: 700 }}>
          {l.from} → {l.to} is {l.courseMag < 180 ? 'east' : 'west'}-bound ({deg(l.courseMag)} magnetic): {fmt(o.altitude)} ft is a{l.courseMag < 180 ? ' west' : 'n east'}-bound VFR altitude. Use {fmt(o.altitude - 1000)} or {fmt(o.altitude + 1000)} ft on this leg.
        </p>
      ))}
      <p className="t-sm mut">Course and heading are magnetic. Each leg uses the winds aloft nearest that leg. Fuel is in gallons; the climb is counted on the first leg (or the next, if it’s short).</p>
    </div>
  );
}

export function RouteFuelCard({ rf, windsState, tail, from, to, onAltitude, onPower, mode, onMode, aiPick, onBackToAi, flight }: {
  rf: RouteFuel;
  windsState: WindsState | null;
  tail: string | null;
  from: string; to: string;
  onAltitude: (alt: number | null) => void;
  /** null = back to the default (the aircraft's usual setting, or the AI pick). */
  onPower: (p: PowerSetting | null) => void;
  mode: AltitudePick;
  onMode: (m: AltitudePick) => void;
  aiPick: AiPickView | null;
  onBackToAi: () => void;
  /** With fuel stops: which flight this card is (the altitude choice and power boxes show only on the first). */
  flight?: { n: number; of: number; refuelAt: string | null };
}) {
  const p = rf.plan;
  const c = p?.chosen ?? null;
  const w = rf.winds;
  // The row marked as suggested: ★ for quickest / least fuel, "AI" for Claude's pick at this power.
  const starred = mode === 'ai' ? null : p?.best ?? null;
  const ai = mode === 'ai' && aiPick?.status === 'checked' && aiPick.outcome.status !== 'not-found' ? aiPick.outcome.pick : null;
  const aiAlt = ai && rf.power && ai.rpm === rf.power.rpm && ai.mp === (rf.power.mp ?? null) ? ai.option.altitude : null;
  const aiId = ai ? ai.id : null;
  const tap = (o: { altitude: number }) => onAltitude(starred && o.altitude === starred.altitude ? null : o.altitude);
  return (
    <section className="card" aria-labelledby={flight ? `fuel-h${flight.n}` : 'fuel-h'} style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h2 id={flight ? `fuel-h${flight.n}` : 'fuel-h'} className="t-h3">{flight ? <>Flight {flight.n} of {flight.of}: {from} → {to}</> : <>Route &amp; fuel</>}</h2>
        <span className="t-sm mut num">
          {rf.points.length > 2
            ? <>{rf.points.join(' → ')} · {fmt(rf.distanceNm)} NM (direct {fmt(rf.directNm)} NM, +{fmt(rf.distanceNm - rf.directNm)} NM)</>
            : <>{from} → {to} · {fmt(rf.distanceNm)} NM direct{p ? ` · course ${deg(p.courseMag)} magnetic` : ''}</>}
          {tail ? ` · ${tail}` : ''}
        </span>
      </div>

      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <span className="t-sm mut" style={{ flex: '1 1 200px' }}>
          Departing {new Date(rf.departSec * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })} {flight && flight.n > 1 ? '(after your time on the ground at the stop)' : '(set at the top)'}.{' '}
          {rf.standardDay && <span className="c-ca">{from} has no weather report, so the climb uses a standard day. </span>}
          {windsState?.status === 'loading' && 'Getting winds aloft…'}
          {windsState?.status !== 'loading' && w && (
            <>Winds aloft: FB forecast valid {zulu(w.forecast.validAt)} (for use {zulu(w.forecast.useFrom)}–{zulu(w.forecast.useTo)}), blended from {w.stations.slice(0, 4).map((s) => `${s.id} (${s.nm} NM off route)`).join(', ')}.</>
          )}
          {windsState?.status !== 'loading' && !w && <span className="c-ca">Winds aloft not available{windsState?.status === 'failed' ? ' (couldn’t get the FB forecast)' : ' near this route'}: worked out with no wind.</span>}
        </span>
      </div>

      {!flight && <div className="fld" style={{ maxWidth: 260 }}>
        <label className="fld-l" htmlFor="pick-by">Suggest altitude for</label>
        <select id="pick-by" className="inp" value={mode} style={{ minHeight: 44, fontSize: 16 }}
          onChange={(e) => { onAltitude(null); onPower(null); onMode(e.target.value as AltitudePick); }}>
          {MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
      </div>}

      {rf.perf?.cruise?.rows.length && (!flight || flight.n === 1) ? <PowerBoxes rf={rf} by={mode === 'fuel' ? 'fuel' : 'time'} aiId={aiId} onPower={onPower} onAltitude={onAltitude} /> : null}

      {rf.missing && <p className="t-sm mut">{rf.missing}</p>}
      {p?.missing && <p className="t-sm mut">{p.missing}</p>}

      {p && !p.missing && (
        <>
          <Suggestion p={p} mode={mode} aiPick={aiPick} onBackToAi={onBackToAi} />
          {p.options.length > 0 && (
            <div className="tbl-wrap">
              <table className="tbl num" style={{ fontSize: 14 }}>
                <thead>
                  <tr><th>Altitude</th><th>Wind</th><th className="r">H/T</th><th className="r">GS</th><th className="r">Time</th><th className="r">Fuel</th></tr>
                </thead>
                <tbody>
                  {p.options.map((o) => {
                    const on = c?.option === o;
                    return (
                      <tr key={o.altitude} className={`${o === starred || o.altitude === aiAlt ? 'best' : ''} ${on ? 'shown' : ''}`} onClick={() => tap(o)} style={{ cursor: 'pointer' }}>
                        <td style={{ fontWeight: 700, whiteSpace: 'nowrap' }}>
                          <button type="button" className="rw-pick" aria-pressed={on} aria-label={`Use ${o.altitude} feet`} onClick={(e) => { e.stopPropagation(); tap(o); }}>{fmt(o.altitude)}</button>
                          {o === starred && <span className="c-go" title="Suggested" aria-label="suggested" style={{ marginLeft: 4 }}>★</span>}
                          {o.altitude === aiAlt && <span className="ai" title="Claude’s pick" style={{ marginLeft: 6 }}>AI</span>}
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>{o.wind ? <>{deg(o.wind.dir)}/{o.wind.spd}<span className="t-sm mut" style={{ display: 'block' }}>{fmt(o.wind.temp)} °C</span></> : '—'}</td>
                        <td className={`r ${o.tri.headwind > 0.5 ? 'c-ca' : ''}`} style={{ whiteSpace: 'nowrap' }}>{Math.abs(o.tri.headwind) < 0.5 ? '0' : `${fmt(Math.abs(o.tri.headwind))} ${o.tri.headwind > 0 ? 'H' : 'T'}`}</td>
                        <td className="r" style={{ whiteSpace: 'nowrap' }}>{fmt(o.tri.gs)}</td>
                        <td className="r">{hm(o.timeMin)}</td>
                        <td className="r">{fmt(o.tripGal, 1)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="t-sm mut">{rf.points.length > 2 ? 'Each altitude is worked out leg by leg over the whole route; wind and H/T here are averaged along it. ' : ''}Tap an altitude to plan with it. {mode === 'ai' ? 'AI = Claude’s pick.' : '★ = suggested.'} H = headwind, T = tailwind (knots). GS = ground speed in knots. Time and fuel (gallons) are takeoff to landing (climb + cruise). Not checked: terrain, airspace, clouds or freezing level.</p>
          {p.skipped.length > 0 && (
            <details>
              <summary>Altitudes left out ({p.skipped.length})</summary>
              <ul className="t-sm" style={{ listStyle: 'disc', paddingLeft: 20 }}>
                {p.skipped.map((s) => <li key={`${s.altitude}${s.why}`}><span className="num">{fmt(s.altitude)} ft</span>: {s.why}</li>)}
              </ul>
            </details>
          )}

          {c && c.option.legs.length > 1 && <LegTable o={c.option} />}

          {c && (
            <div className="well" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
                <span style={{ fontWeight: 700, fontSize: 17 }}>Fuel at <span className="num">{fmt(c.option.altitude)} ft</span></span>
                <span className={`chip ${CHIP[c.status][0]}`}><i className="dot" />{CHIP[c.status][1]}</span>
              </div>
              <table className="tbl num" style={{ fontSize: 14 }}>
                <tbody>
                  <Line label={flight?.refuelAt ? `On board after refuelling at ${flight.refuelAt}` : 'On board (W&B loading)'} amount={`${fmt(c.onBoard, 1)} gal`} />
                  <Line label="Taxi and run-up" amount={`−${fmt(c.taxi, 1)} gal`} note={c.taxiNote} />
                  <Line label={`Climb to ${fmt(c.option.altitude)}`} amount={`−${fmt(c.option.climb.fuelGal, 1)} gal`} note={`${fmt(c.option.climb.timeMin)} min, ${fmt(c.option.climb.distNm)} NM (POH, no wind)`} />
                  <Line label={`Cruise ${fmt(c.option.cruise.distNm)} NM`} amount={`−${fmt(c.option.cruise.fuelGal, 1)} gal`} note={`${hm(c.option.cruise.timeMin)} at ${fmt(c.option.gph, 1)} gal/hr, ${fmt(c.option.tas)} KTAS${c.option.pct !== null ? `, ${fmt(c.option.pct)}% power` : ''}`} />
                  <Line label="Descent" amount="—" note="Counted as cruise" />
                  <Line label="Fuel at landing" strong amount={`${fmt(c.landing, 1)} gal`} note={c.landing > 0 ? `${hm(c.landingMin)} at cruise burn` : undefined} bad={c.status === 'fail'} />
                  <Line label="Your reserve" amount={`${fmt(c.reserveGal, 1)} gal`} note={`${hm((c.reserveGal / c.option.gph) * 60)} · legal minimum ${c.legalMin} min (${c.night ? 'night' : 'day'})`} />
                </tbody>
              </table>
              <span className={`t-sm ${CHIP[c.status][0]}`} style={{ fontWeight: 700 }}>{c.reason}.</span>
              <span className="t-sm mut">Arrive about {new Date(c.arriveSec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. {flight && flight.n > 1 ? 'This flight’s W&B (refuelled tanks, this trip fuel) is checked in the banner.' : 'This trip fuel is used for the landing weight on the W&B check.'}</span>
              {c.option.edges.length > 0 && <p className="t-sm c-ca">{c.option.edges.join(' ')}</p>}
              <details>
                <summary>Show the math</summary>
                <Steps steps={c.option.steps} edges={[]} />
              </details>
            </div>
          )}
        </>
      )}
    </section>
  );
}
