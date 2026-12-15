// "Fuel stops" on the briefing: when the trip is too long for your fuel (or you ask), stops
// along the route that sell your fuel, the time each adds, and a link to AirNav for prices.
// Picking one turns the trip into two (or three) flights, each planned like Route & fuel.
import { useEffect, useState } from 'react';
import type { AircraftProfile, Loading } from '../lib/aircraft';
import { position, type Metar, type StationData } from '../lib/api';
import { airportPerf } from './PerfCard';
import { hm, isNight } from '../lib/flightPlan';
import { pathNm, type LatLon } from '../lib/geo';
import { modelVariation } from '../lib/magvar';
import type { Minimums } from '../lib/minimums';
import type { Waypoint } from '../lib/route';
import { computeWb, type WbResult } from '../lib/wb';
import {
  airnavUrl, allFuelAirports, asStation, corridor, pickStar, searchStops, sellsFuel, splitAtStops, spread, SHOW_STOPS, tripOf, usableRunways, withStops,
  type FlightResult, type FuelAirport, type Status, type StopCandidate, type StopOption, type TripPlan,
} from '../lib/fuelStops';
import { routeFuel, type PowerSetting, type RouteFuel, type WindsState } from './RouteFuelCard';
import type { BriefAircraftChoice } from './BriefAircraft';

/** A fuel stop you picked. */
export interface StopPick {
  id: string;
  name: string;
  pos: LatLon;
  /** How many waypoints (Via) come before it. */
  insertAt: number;
  fa: FuelAirport;
}

export const pickOf = (c: StopCandidate): StopPick => ({ id: c.a.id, name: c.a.name, pos: c.a.pos, insertAt: c.insertAt, fa: c.a });

/** Fuel taken on at a stop. */
export interface Refuel {
  at: string;
  landedGal: number;
  toGal: number;
  fullGal: number;
  /** Not filled up, to stay inside the W&B limits. */
  capped: boolean;
  /** false = even without more fuel the W&B fails. */
  wbOk: boolean;
}

/** One flight of the trip, with everything the cards need. */
export interface TripFlight {
  n: number;
  from: string;
  to: string;
  via: Waypoint[];
  rf: RouteFuel;
  /** The aircraft and loading for this flight (the refuelled tanks after a stop). */
  choice: BriefAircraftChoice;
  /** W&B with this flight's planned taxi and trip fuel. */
  wb: WbResult | null;
  /** Fuel taken on before this flight (none for the first). */
  refuel: Refuel | null;
  result: FlightResult;
}

export interface Trip {
  flights: TripFlight[];
  plan: TripPlan;
}

const gal = (n: number) => `${n.toFixed(1)} gal`;
const fullOf = (p: AircraftProfile) => p.fuelTanks.reduce((s, t) => s + t.usableGal, 0);

/** Tanks filled to `g` gallons in all, shared by tank size. */
function tanksAt(p: AircraftProfile, g: number): Record<string, number> {
  const full = fullOf(p);
  return Object.fromEntries(p.fuelTanks.map((t) => [t.id, full > 0 ? (t.usableGal * g) / full : 0]));
}

/** Fill up, unless that puts the next flight outside the W&B: then the most fuel that still passes. */
export function refuelFor(p: AircraftProfile, loading: Loading, at: string, landedGal: number, taxiGal: number, tripGal: number): Refuel {
  const full = fullOf(p);
  const landed = Math.min(Math.max(0, landedGal), full);
  const ok = (g: number) => computeWb(p, { ...loading, fuelGal: tanksAt(p, g), taxiGal, tripGal: Math.min(tripGal, Math.max(0, g - taxiGal)) }).ok;
  const base = { at, landedGal: landed, fullGal: full };
  if (ok(full)) return { ...base, toGal: full, capped: false, wbOk: true };
  if (!ok(landed)) return { ...base, toGal: full, capped: false, wbOk: false };
  let lo = landed, hi = full;
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    if (ok(mid)) lo = mid; else hi = mid;
  }
  return { ...base, toGal: Math.floor(lo * 10) / 10, capped: true, wbOk: true };
}

interface Pt { id: string; pos: LatLon; wp?: Waypoint }

export interface TripArgs {
  choice: BriefAircraftChoice;
  from: string; to: string;
  via: Waypoint[];
  stops: StopPick[];
  /** Weather and runways for every airport, the stops included. */
  stations: Record<string, StationData>;
  /** Magnetic variation by airport (else the World Magnetic Model). */
  variations: Record<string, number>;
  windsState: WindsState | null;
  departSec: number;
  minimums: Minimums;
  power: PowerSetting | null;
  pickBy: 'time' | 'fuel';
  /** Your altitude for each flight (null = the suggested one). */
  altitudes?: (number | null)[];
}

/** Works out each flight in turn: fuel at each stop, the refuel, and when the next flight leaves. */
export function planTrip(a: TripArgs): Trip | null {
  const start = position(a.stations[a.from] ?? {});
  const end = position(a.stations[a.to] ?? {});
  if (!start || !end) return null;
  const wp = (s: StopPick): Waypoint => ({ id: s.id, kind: 'airport', name: s.name, pos: s.pos });
  const { points, stopAt } = withStops<Pt>(
    { id: a.from, pos: start }, a.via.map((w) => ({ id: w.id, pos: w.pos, wp: w })), { id: a.to, pos: end },
    a.stops.map((s) => ({ insertAt: s.insertAt, point: { id: s.id, pos: s.pos, wp: wp(s) } })),
  );
  const segs = splitAtStops(points, stopAt);
  const profile = a.choice.profile;
  let choice: BriefAircraftChoice = a.choice;
  let depart = a.departSec;
  let refuel: Refuel | null = null;
  const flights: TripFlight[] = [];
  segs.forEach((seg, k) => {
    const f = seg[0], t = seg[seg.length - 1];
    const via = seg.slice(1, -1).map((p) => p.wp!);
    const rf = routeFuel({
      choice, from: f.id, to: t.id, stations: a.stations,
      variation: a.variations[f.id] ?? modelVariation(f.pos.lat, f.pos.lon),
      windsState: a.windsState, departSec: depart, minimums: a.minimums, chosenAltitude: a.altitudes?.[k] ?? null,
      power: a.power, pickBy: a.pickBy, via, standardDay: k > 0,
    });
    const c = rf.plan?.chosen ?? null;
    const reasons: string[] = [];
    let status: Status = 'ok';
    if (!c) {
      status = 'fail';
      reasons.push(rf.missing ?? rf.plan?.missing ?? 'No cruise altitude works');
    } else if (c.status !== 'ok') {
      status = c.status;
      reasons.push(c.reason);
    }
    const wb = c ? computeWb(profile, { ...choice.loading, taxiGal: c.taxi, tripGal: Math.max(0, c.option.tripGal) }) : null;
    if (wb && !wb.ok) {
      status = 'fail';
      reasons.push(...wb.problems.filter((x) => x.level === 'fail').map((x) => x.text));
    }
    const onBoard = profile.fuelTanks.reduce((s, tk) => s + (choice.loading.fuelGal[tk.id] ?? 0), 0);
    flights.push({
      n: k + 1, from: f.id, to: t.id, via, rf, choice, wb, refuel,
      result: {
        from: f.id, to: t.id, departSec: depart, arriveSec: c ? c.arriveSec : depart,
        timeMin: c ? c.option.timeMin : 0, tripGal: c ? c.option.tripGal : 0,
        onBoardGal: onBoard, landingGal: c ? c.landing : 0, altitude: c ? c.option.altitude : null, status, reasons,
      },
    });
    if (k < segs.length - 1) {
      // Refuel at the stop, then the next flight leaves after your time on the ground.
      const next = segs[k + 1];
      const perNm = c && rf.distanceNm > 0 ? c.option.tripGal / rf.distanceNm : 0;
      const estTrip = perNm * pathNm(next.map((p) => p.pos));
      refuel = refuelFor(profile, choice.loading, t.id, c ? c.landing : 0, choice.loading.taxiGal, estTrip);
      const loading = { ...choice.loading, fuelGal: tanksAt(profile, refuel.toGal) };
      choice = { ...choice, loading, result: computeWb(profile, loading), planned: undefined, fuelNote: undefined };
      depart = (c ? c.arriveSec : depart) + a.minimums.stopGroundMin * 60;
    }
  });
  return { flights, plan: tripOf(flights.map((x) => x.result), a.minimums.stopGroundMin) };
}

// ---------- Checking a stop's runway before it's suggested ----------

/** A calm standard day at the airport (the real weather is checked once you pick the stop). */
function standardMetar(a: FuelAirport): Metar {
  return {
    icaoId: a.id, obsTime: 0, rawOb: '', wdir: 0, wspd: 0, wgst: null, visib: 10, altim: 1013.25,
    temp: Math.round(15 - (2 * a.elevFt) / 1000), dewp: null, wxString: null, clouds: [],
  };
}

/** Hard runway (lit, if it's dark) long enough to land and take off again: POH tables with your margin, else your shortest-runway setting. */
export function stopRunwayCheck(a: FuelAirport, night: boolean, profile: AircraftProfile, landingWeight: number, takeoffWeight: number, minimums: Minimums): { ok: boolean; why: string } {
  const rws = usableRunways(a, night);
  if (!rws.length) return { ok: false, why: night ? 'no lit hard-surface runway (you’d be there after dark)' : 'no hard-surface runway' };
  const st: StationData = { ...asStation(a, rws), metar: standardMetar(a) };
  const none = { lengths: {}, grass: {}, askOn: [] };
  const checks = ([['landing', landingWeight], ['takeoff', takeoffWeight]] as const).map(([phase, w]) => airportPerf(profile, a.id, phase, w, st, 0, minimums.perfMarginPct, none));
  if (checks.every((c) => c.missing)) {
    const longest = Math.max(...rws.map((r) => r.lengthFt));
    return longest >= minimums.shortestRunwayFt ? { ok: true, why: '' } : { ok: false, why: `longest runway ${longest.toLocaleString('en-US')} ft is under your ${minimums.shortestRunwayFt.toLocaleString('en-US')} ft` };
  }
  for (const c of checks) {
    if (!c.missing && c.best && c.best.status === 'fail') return { ok: false, why: `${c.phase}: ${c.best.reason}` };
    if (!c.missing && !c.best) return { ok: false, why: `${c.phase}: no runway fits` };
  }
  return { ok: true, why: '' };
}

// ---------- Looking for stops ----------

export interface StopSearch {
  status: 'loading' | 'ready' | 'failed';
  options: StopOption[];
  /** One stop or two. */
  stops: number;
  /** Airports near the route that sell your fuel. */
  near: number;
  /** The search this is for. */
  key: string;
}

/** Looks for stops when wanted (once per briefing, aircraft, loading and departure time). */
export function useStopSearch(args: Omit<TripArgs, 'stops' | 'altitudes'> | null, directMin: number | null, wanted: boolean, key: string): StopSearch | null {
  const [state, setState] = useState<StopSearch | null>(null);
  const full = `${key}|${wanted}`;
  useEffect(() => {
    if (!args || !wanted) { setState(null); return; }
    let live = true;
    setState({ status: 'loading', options: [], stops: 0, near: 0, key });
    // Let the page draw "Looking…" first: this works out a few hundred flights.
    const timer = setTimeout(() => {
      void allFuelAirports().then(({ airports }) => {
        if (!live) return;
        try {
          const r = findStops(args, airports, directMin);
          setState({ status: 'ready', ...r, key });
        } catch {
          setState({ status: 'failed', options: [], stops: 0, near: 0, key });
        }
      });
    }, 30);
    return () => { live = false; clearTimeout(timer); };
  }, [full]); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

/** Every stop near the route that sells your fuel, worked out as a trip; the ones that work, quickest first. */
export function findStops(args: Omit<TripArgs, 'stops' | 'altitudes'>, airports: FuelAirport[], directMin: number | null): { options: StopOption[]; stops: number; near: number } {
  const start = position(args.stations[args.from] ?? {});
  const end = position(args.stations[args.to] ?? {});
  if (!start || !end) return { options: [], stops: 0, near: 0 };
  const type = args.choice.profile.fuelTanks[0]?.fuelType ?? 'avgas';
  const path = [start, ...args.via.map((w) => w.pos), end];
  const cands = corridor(airports.filter((a) => sellsFuel(a.fuel, type) && usableRunways(a, false).length), path, [args.from, args.to]);
  const plan = (stops: StopCandidate[]): TripPlan | null => {
    const picks = stops.map(pickOf);
    const stations = { ...args.stations };
    for (const s of picks) stations[s.id] ??= asStation(s.fa);
    const trip = planTrip({ ...args, stations, stops: picks });
    if (!trip) return null;
    const results = trip.flights.map((f) => ({ ...f.result, reasons: [...f.result.reasons] }));
    // Each stop's runway, for the weights and the daylight when you'd be there.
    stops.forEach((s, k) => {
      const inF = trip.flights[k], outF = trip.flights[k + 1];
      if (!inF.wb || !outF?.wb) return;
      const night = isNight(s.a.pos, inF.result.arriveSec) || isNight(s.a.pos, outF.result.departSec);
      const rc = stopRunwayCheck(s.a, night, args.choice.profile, inF.wb.landing.weight, outF.wb.takeoff.weight, args.minimums);
      if (!rc.ok) { results[k].status = 'fail'; results[k].reasons.push(`${s.a.id}: ${rc.why}`); }
    });
    return tripOf(results, args.minimums.stopGroundMin);
  };
  const r = searchStops(cands, plan, { directMin });
  return { options: r.options, stops: r.stops, near: cands.length };
}

/** The AirNav link for one stop, where pilots report fuel prices. */
function AirNavLink({ airport }: { airport: string }) {
  return <div><a className="btn btn-s btn-sm" href={airnavUrl(airport)} target="_blank" rel="noopener noreferrer">Check fuel price on AirNav ↗</a></div>;
}

// ---------- The card ----------

const CHIP = { ok: ['c-go', 'GO'], caution: ['c-ca', 'CAUTION'], fail: ['c-ng', 'NO-GO'] } as const;
const n0 = (n: number) => Math.round(n).toLocaleString('en-US');
const time = (sec: number) => new Date(sec * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function FuelStopsCard({ trip, stops, search, wanted, directStatus, onPick, onRemove, onAsk, onHide, groundMin, aiNote }: {
  /** The trip with your stops (null = no stops picked). */
  trip: Trip | null;
  stops: StopPick[];
  search: StopSearch | null;
  /** The list of suggestions is showing. */
  wanted: boolean;
  /** The fuel check with no stop. */
  directStatus: Status | null;
  onPick: (o: StopOption) => void;
  onRemove: () => void;
  onAsk: () => void;
  onHide: () => void;
  groundMin: number;
  /** Shown when the AI altitude pick isn't used because of the stops. */
  aiNote: boolean;
}) {
  const shown = search?.status === 'ready' ? spread(search.options, SHOW_STOPS) : [];
  const star = pickStar(shown);
  return (
    <section className="card" aria-labelledby="stops-h" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8 }}>
        <h2 id="stops-h" className="t-h3">Fuel stops</h2>
        {trip && <span className={`chip ${CHIP[trip.plan.status][0]}`}><i className="dot" />{CHIP[trip.plan.status][1]}</span>}
      </div>

      {trip && (
        <>
          <p className="num" style={{ fontWeight: 700 }}>
            {trip.flights.map((f, k) => (k === 0 ? f.from : '')).join('')}
            {trip.flights.map((f) => <span key={f.n}> → {f.to}{f.n < trip.flights.length ? <span className="t-sm mut" style={{ fontWeight: 400 }}> (fuel stop, {groundMin} min)</span> : null}</span>)}
          </p>
          <div className="tbl-wrap">
            <table className="tbl num" style={{ fontSize: 14 }}>
              <thead><tr><th>Flight</th><th className="r">Dist</th><th className="r">Alt</th><th className="r">Time</th><th className="r">Fuel</th><th className="r">Land with</th><th /></tr></thead>
              <tbody>
                {trip.flights.map((f) => (
                  <tr key={f.n}>
                    <td style={{ whiteSpace: 'nowrap', fontWeight: 700 }}>{f.from} → {f.to}<span className="t-sm mut" style={{ display: 'block', fontWeight: 400 }}>{time(f.result.departSec)}–{time(f.result.arriveSec)}</span></td>
                    <td className="r">{n0(f.rf.distanceNm)}</td>
                    <td className="r">{f.result.altitude !== null ? n0(f.result.altitude) : '—'}</td>
                    <td className="r">{hm(f.result.timeMin)}</td>
                    <td className="r">{f.result.tripGal.toFixed(1)}</td>
                    <td className="r">{f.result.landingGal.toFixed(1)}</td>
                    <td><span className={CHIP[f.result.status][0]} style={{ fontWeight: 700 }}>{f.result.status === 'ok' ? '✓' : CHIP[f.result.status][1]}</span></td>
                  </tr>
                ))}
                <tr>
                  <td style={{ fontWeight: 700 }}>Total</td><td className="r" style={{ fontWeight: 700 }}>{n0(trip.flights.reduce((t, f) => t + f.rf.distanceNm, 0))}</td><td />
                  <td className="r" style={{ fontWeight: 700 }}>{hm(trip.plan.totalMin)}</td><td className="r" style={{ fontWeight: 700 }}>{trip.flights.reduce((t, f) => t + f.result.tripGal, 0).toFixed(1)}</td><td /><td />
                </tr>
              </tbody>
            </table>
          </div>
          <p className="t-sm mut">Time in the total includes {groundMin} min on the ground at each stop (Settings). Fuel is climb + cruise in gallons; land with = fuel at landing.</p>
          {trip.flights.flatMap((f) => f.result.reasons.map((r) => <p key={`${f.n}${r}`} className={`t-sm ${CHIP[f.result.status][0]}`} style={{ fontWeight: 700 }}>{f.from} → {f.to}: {r}</p>))}
          {trip.flights.filter((f) => f.refuel).map((f) => {
            const r = f.refuel!;
            const s = stops.find((x) => x.id === r.at);
            return (
              <div key={r.at} className="well" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
                  <span style={{ fontWeight: 700, fontSize: 17 }}>{r.at}{s ? ` · ${s.name}` : ''}</span>
                  <span className="t-sm mut">{s ? s.fa.fuel.join(', ') : ''}</span>
                </div>
                <span className="t-sm">
                  Land with {gal(r.landedGal)}. {r.capped
                    ? <b className="c-ca">Refuel to {gal(r.toGal)}, not full ({gal(r.fullGal)}): more would put the next flight outside the W&amp;B limits.</b>
                    : <>Refuel to {gal(r.toGal)} (full).</>}
                  {!r.wbOk && <b className="c-ng"> The W&amp;B fails for the next flight even without more fuel.</b>}
                </span>
                <AirNavLink airport={r.at} />
              </div>
            );
          })}
          {aiNote && <p className="t-sm mut">With fuel stops, each flight uses the quickest altitude (Claude’s altitude pick is for the non-stop trip).</p>}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-s btn-sm" onClick={onRemove}>Remove {stops.length > 1 ? 'stops' : 'stop'}</button>
            {!wanted && <button type="button" className="btn btn-g btn-sm" onClick={onAsk}>Pick a different stop</button>}
          </div>
        </>
      )}

      {!trip && !wanted && (
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <span className="t-sm mut" style={{ flex: '1 1 220px' }}>
            {directStatus === 'ok' ? 'Your fuel works without a stop. Want one anyway (cheaper fuel, a break)?'
              : directStatus === 'caution' ? 'Non-stop, you’d land close to your reserve. A fuel stop gives you more margin.'
              : 'No fuel plan yet (see Route & fuel), so stops can’t be suggested.'}
          </span>
          {directStatus && <button type="button" className="btn btn-s btn-sm" onClick={onAsk}>Add a fuel stop</button>}
        </div>
      )}

      {wanted && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {!trip && directStatus && directStatus !== 'ok' && (
            <p className={`t-sm ${CHIP[directStatus][0]}`} style={{ fontWeight: 700 }}>
              {directStatus === 'fail' ? 'Not enough fuel to fly it non-stop with your reserve.' : 'Non-stop, you’d land close to your reserve.'} Suggested fuel stops:
            </p>
          )}
          {(!search || search.status === 'loading') && <p className="t-sm mut">Looking for fuel stops along the route…</p>}
          {search?.status === 'failed' && <p className="t-sm c-ca">Couldn’t look for fuel stops.</p>}
          {search?.status === 'ready' && !shown.length && (
            <p className="t-sm c-ca">
              {search.near ? `None of the ${search.near} airports near the route that sell your fuel works with ${search.stops > 1 ? 'one or two stops' : 'one stop'} (reserve, runway length, lit runway after dark or W&B).` : 'No airports near the route sell your fuel.'}
              {' '}The Route &amp; fuel card shows why a flight doesn’t work; a different route (Via) or less weight may help.
            </p>
          )}
          {shown.length > 0 && (
            <div className="tbl-wrap">
              <table className="tbl num" style={{ fontSize: 14 }}>
                <thead><tr><th>Stop</th><th className="r">From dep</th><th>Fuel price</th><th className="r">Adds</th><th className="r">Altitudes</th></tr></thead>
                <tbody>
                  {shown.map((o, k) => {
                    const on = stops.length === o.stops.length && o.stops.every((s, j) => stops[j]?.id === s.a.id);
                    return (
                      <tr key={o.stops.map((s) => s.a.id).join('+')} className={`${star?.index === k ? 'best' : ''} ${on ? 'shown' : ''}`} onClick={() => onPick(o)} style={{ cursor: 'pointer' }}>
                        <td style={{ minWidth: 150 }}>
                          {o.stops.map((s, j) => (
                            <span key={s.a.id} style={{ display: 'block' }}>
                              <button type="button" className="rw-pick" aria-pressed={on} onClick={(e) => { e.stopPropagation(); onPick(o); }}>{s.a.id}</button>
                              {j === 0 && star?.index === k && <span className="c-go" title="Suggested" aria-label="suggested" style={{ marginLeft: 4 }}>★</span>}
                              <span className="t-sm mut" style={{ display: 'block', fontFamily: 'inherit' }}>{s.a.name}{s.offNm >= 1 ? ` · ${n0(s.offNm)} NM off route` : ''}</span>
                            </span>
                          ))}
                        </td>
                        <td className="r" style={{ verticalAlign: 'top' }}>{o.stops.map((s) => <span key={s.a.id} style={{ display: 'block' }}>{n0(s.alongNm)} NM</span>)}</td>
                        <td style={{ verticalAlign: 'top' }}>
                          {o.stops.map((s) => (
                            <span key={s.a.id} className="t-sm" style={{ display: 'block', whiteSpace: 'nowrap' }}>
                              <a href={airnavUrl(s.a.id)} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>Check ↗</a>
                            </span>
                          ))}
                        </td>
                        <td className="r" style={{ verticalAlign: 'top' }}>+{hm(Math.max(0, o.addedMin))}{o.trip.status === 'caution' && <span className="t-sm c-ca" style={{ display: 'block' }}>close to reserve</span>}</td>
                        <td className="r" style={{ verticalAlign: 'top' }}>{o.trip.flights.map((f, j) => <span key={j} className="t-sm mut" style={{ display: 'block', whiteSpace: 'nowrap' }}>{f.altitude !== null ? `${n0(f.altitude)} ft` : '—'}</span>)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {shown.length > 0 && (
            <p className="t-sm mut">
              {star ? `★ = suggested: ${star.why}. ` : ''}Adds = extra time compared with flying it non-stop, including {groundMin} min on the ground{search && search.stops > 1 ? ' at each stop' : ''}. Each stop sells your fuel, has a hard-surface runway long enough for your POH landing and takeoff (calm, standard day, with your margin; the real weather is checked once you pick it), lit if you’d be there after dark, and every flight keeps your reserve. “Check” opens the airport on AirNav. Tap a stop to plan with it.
            </p>
          )}
          {(trip || directStatus !== 'fail') && <div><button type="button" className="btn btn-g btn-sm" onClick={onHide}>Close the list</button></div>}
        </div>
      )}
    </section>
  );
}
