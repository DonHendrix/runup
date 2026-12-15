import { describe, expect, it } from 'vitest';
import backup from '../test/fixtures/sample-fleet.json';
import type { AircraftProfile, Loading } from './aircraft';
import type { Metar, StationData } from './api';
import { DEFAULT_MINIMUMS } from './minimums';
import type { CruiseRow, Performance } from './performance';
import { computeWb } from './wb';
import {
  airportsFromRows, asStation, corridor, isFuelOutage, isHard, pickStar, searchStops, sellsFuel, splitAtStops, spread, tripOf, usableRunways, withStops,
  type FlightResult, type FuelAirport, type StopCandidate, type StopOption, type TripPlan,
} from './fuelStops';
import { findStops, planTrip, refuelFor, type StopPick } from '../components/FuelStopsCard';
import type { BriefAircraftChoice } from '../components/BriefAircraft';

const fa = (id: string, lat: number, lon: number, over: Partial<FuelAirport> = {}): FuelAirport => ({
  id, name: id, pos: { lat, lon }, elevFt: 500, fuel: ['100LL', 'A'],
  runways: [{ id: '17/35', lengthFt: 5000, widthFt: 75, surface: 'ASPH', lit: true, trueHdg: 170 }], ...over,
});

describe('the FAA fuel list', () => {
  it('reads rows', () => {
    const [a] = airportsFromRows([['KTYR', 'TYLER POUNDS RGNL', 32.35, -95.4, 544, '100LL,A', [['04/22', 8334, 150, 'CONC', 1, 45]]]]);
    expect(a).toEqual({ id: 'KTYR', name: 'Tyler Pounds Rgnl', pos: { lat: 32.35, lon: -95.4 }, elevFt: 544, fuel: ['100LL', 'A'], runways: [{ id: '04/22', lengthFt: 8334, widthFt: 150, surface: 'CONC', lit: true, trueHdg: 45 }] });
  });
  it('knows which fuel your aircraft can use', () => {
    expect(sellsFuel(['100LL', 'A'], 'avgas')).toBe(true);
    expect(sellsFuel(['UL94'], 'avgas')).toBe(true);
    expect(sellsFuel(['MOGAS'], 'avgas')).toBe(false);
    expect(sellsFuel(['A+'], 'avgas')).toBe(false);
    expect(sellsFuel(['A+'], 'jetA')).toBe(true);
    expect(sellsFuel(['A1', 'J8'], 'jetA')).toBe(true);
    expect(sellsFuel(['100LL'], 'jetA')).toBe(false);
  });
  it('hard runways, lit ones after dark', () => {
    expect(['ASPH', 'CONC', 'ASPH-CONC', 'PEM'].map(isHard)).toEqual([true, true, true, true]);
    expect(['TURF', 'GRVL', 'WATER', 'TURF-ASPH'].map(isHard)).toEqual([false, false, false, false]);
    const a = fa('X', 0, 0, { runways: [{ id: '1/19', lengthFt: 3000, widthFt: 60, surface: 'ASPH', lit: false, trueHdg: 10 }, { id: '9/27', lengthFt: 2500, widthFt: 100, surface: 'TURF', lit: true, trueHdg: 90 }] });
    expect(usableRunways(a, false).map((r) => r.id)).toEqual(['1/19']);
    expect(usableRunways(a, true)).toEqual([]);
  });
  it('looks like the weather service’s airport data (elevation in meters)', () => {
    const s = asStation(fa('KTYR', 32.35, -95.4, { elevFt: 544 }));
    expect(s.airport?.elev).toBeCloseTo(165.8, 1);
    expect(s.airport?.runways?.[0]).toEqual({ id: '17/35', alignment: 170, dimension: '5000x75', surface: 'ASPH' });
  });
});

describe('along the route', () => {
  // West to east along 32° N: 0° to 4° east of -98 is about 203 NM.
  const path = [{ lat: 32, lon: -98 }, { lat: 32, lon: -96 }, { lat: 32, lon: -94 }];
  it('keeps airports close to the route and away from its ends, in order, with how many waypoints come first', () => {
    const list = [fa('MID', 32.2, -95.5), fa('EARLY', 31.9, -97.5), fa('FAR', 33.0, -96), fa('START', 32, -97.9), fa('KDEP', 32, -97)];
    const c = corridor(list, path, ['DEP']);
    expect(c.map((x) => x.a.id)).toEqual(['EARLY', 'MID']);
    expect(c[0].insertAt).toBe(0);
    expect(c[1].insertAt).toBe(1);
    expect(c[1].offNm).toBeCloseTo(12, 0);
  });
  it('puts stops in among the waypoints and splits the route at them', () => {
    const { points, stopAt } = withStops('A', ['w1', 'w2'], 'B', [{ insertAt: 1, point: 'S' }]);
    expect(points).toEqual(['A', 'w1', 'S', 'w2', 'B']);
    expect(splitAtStops(points, stopAt)).toEqual([['A', 'w1', 'S'], ['S', 'w2', 'B']]);
    const two = withStops('A', [], 'B', [{ insertAt: 0, point: 'S2' }, { insertAt: 0, point: 'S1' }]);
    expect(splitAtStops(two.points, two.stopAt)).toEqual([['A', 'S2'], ['S2', 'S1'], ['S1', 'B']]);
  });
});

describe('choosing stops', () => {
  const cand = (id: string, alongNm: number, offNm = 0): StopCandidate => ({ a: fa(id, 0, 0), alongNm, offNm, insertAt: 0 });
  const flight = (status: FlightResult['status'], timeMin: number): FlightResult => ({ from: '', to: '', departSec: 0, arriveSec: 0, timeMin, tripGal: 0, onBoardGal: 0, landingGal: 0, altitude: 5500, status, reasons: [] });

  it('one stop if any works, quickest first, compared with the non-stop time', () => {
    // A stop at 100 NM leaves 300 NM for flight 2 (too far); 200 NM works; 250 works but is further off route.
    const plan = (s: StopCandidate[]): TripPlan => tripOf([flight('ok', s[0].alongNm / 2), flight(400 - s[0].alongNm > 250 ? 'fail' : 'ok', (400 - s[0].alongNm) / 2 + s[0].offNm)], 45);
    const r = searchStops([cand('A', 100), cand('B', 200), cand('C', 250, 20)], plan, { directMin: 200 });
    expect(r.stops).toBe(1);
    expect(r.options.map((o) => [o.stops[0].a.id, o.addedMin])).toEqual([['B', 45], ['C', 65]]);
  });

  it('about the same time: the most even split first; close to the reserve last', () => {
    const f2 = (status: FlightResult['status'], timeMin: number, landingGal: number): FlightResult => ({ ...flight(status, timeMin), landingGal });
    const trips: Record<string, TripPlan> = {
      EARLY: tripOf([f2('ok', 20, 30), f2('ok', 180, 12)], 45), // right after takeoff: tight at the end
      MIDDLE: tripOf([f2('ok', 100, 22), f2('ok', 102, 21)], 45),
      TIGHT: tripOf([f2('ok', 150, 16), f2('caution', 50, 30)], 45),
    };
    const r = searchStops([cand('EARLY', 40), cand('MIDDLE', 200), cand('TIGHT', 300)], (s) => trips[s[0].a.id], { directMin: 190 });
    expect(r.options.map((o) => o.stops[0].a.id)).toEqual(['MIDDLE', 'EARLY', 'TIGHT']);
  });

  it('the list shows stops spread along the route first', () => {
    const opt = (id: string, alongNm: number): StopOption => ({ stops: [cand(id, alongNm)], trip: tripOf([], 0), addedMin: 0 });
    const list = [opt('A', 100), opt('B', 110), opt('C', 200), opt('D', 120), opt('E', 300)];
    expect(spread(list, 3).map((o) => o.stops[0].a.id)).toEqual(['A', 'C', 'E']);
    expect(spread(list, 4).map((o) => o.stops[0].a.id)).toEqual(['A', 'B', 'C', 'E']);
  });

  it('two stops when no single one works', () => {
    // Each flight can go 160 NM; the trip is 400.
    const plan = (s: StopCandidate[]): TripPlan => {
      const marks = [0, ...s.map((x) => x.alongNm), 400];
      return tripOf(marks.slice(1).map((m, k) => flight(m - marks[k] > 160 ? 'fail' : 'ok', (m - marks[k]) / 2)), 45);
    };
    const r = searchStops([cand('A', 100), cand('B', 150), cand('C', 240), cand('D', 300)], plan, { directMin: 200 });
    expect(r.stops).toBe(2);
    expect(r.options.map((o) => o.stops.map((x) => x.a.id).join('+'))).toEqual(expect.arrayContaining(['B+C', 'B+D', 'A+C']));
    expect(r.options.every((o) => o.addedMin === 90)).toBe(true);
  });

  it('★: the quickest', () => {
    const opt = (id: string, addedMin: number): StopOption => ({ stops: [cand(id, 0)], trip: tripOf([], 0), addedMin });
    expect(pickStar([opt('Q', 14), opt('B', 21)])).toEqual({ index: 0, why: 'little extra time, and it splits the trip most evenly' });
    expect(pickStar([])).toBeNull();
  });
});

describe('“fuel not available” NOTAMs', () => {
  it('finds them, for your kind of fuel', () => {
    expect(isFuelOutage('!TYR 10/045 TYR SVC FUEL 100LL NOT AVBL 2610231200-2610252359', 'avgas')).toBe(true);
    expect(isFuelOutage('TYR SVC SELF SERVE FUEL U/S', 'avgas')).toBe(true);
    expect(isFuelOutage('TYR SVC JET A FUEL NOT AVBL', 'avgas')).toBe(false);
    expect(isFuelOutage('TYR SVC JET A FUEL NOT AVBL', 'jetA')).toBe(true);
    expect(isFuelOutage('TYR RWY 04/22 CLSD', 'avgas')).toBe(false);
    expect(isFuelOutage('TYR SVC FUEL AVBL 0800-1700 ONLY', 'avgas')).toBe(false);
  });
});

// ---------- A whole trip, with the briefing's real planning ----------

const climbRows: [number, number, number, number][] = [
  [0, 0, 0, 0], [2000, 3, 0.8, 4], [4000, 6, 1.5, 8], [6000, 10, 2.2, 13], [8000, 14, 3.0, 19], [10000, 20, 3.9, 27],
];
const cruiseRows: CruiseRow[] = [2000, 4000, 6000, 8000, 10000].map((alt, k) => (
  { altitude: alt, rpm: 2400, cells: [-20, 0, 20].map(() => ({ pct: 70 - k * 4, ktas: 110 + k * 2, gph: 9 - k * 0.5 })) }
));
const perf: Performance = {
  tables: {}, corrections: [],
  climbTfd: { tables: [{ weight: 2550, rows: climbRows.map(([altitude, timeMin, fuelGal, distNm]) => ({ altitude, timeMin, fuelGal, distNm })) }], startTaxiGal: 1.4, hotPctPer10C: 10 },
  cruise: { weight: 2550, isaDevs: [-20, 0, 20], rows: cruiseRows },
  cruiseRpm: 2400,
};
const base = (backup.aircraft as unknown as AircraftProfile[]).find((a) => a.tailNumber === 'N101RU')!;
const profile: AircraftProfile = { ...base, performance: perf };
const baseLoading = (backup.loadings as unknown as Loading[]).find((l) => l.aircraftId === base.id)!;
const full = profile.fuelTanks.reduce((s, t) => s + t.usableGal, 0);
// Just the pilot (170 lb in the first seat).
const pilot = Object.fromEntries(profile.stations.map((st, k) => [st.id, k === 0 ? 170 : 0]));
const choiceWith = (fuelGal: Record<string, number>, stationWeights = pilot): BriefAircraftChoice => {
  const loading = { ...baseLoading, stationWeights, fuelGal };
  return { profile, loading, loadingName: 'test', result: computeWb(profile, loading), isSaved: true };
};
const tanks = Object.fromEntries(profile.fuelTanks.map((t) => [t.id, t.usableGal]));
const metar = (id: string, lat: number, lon: number): Metar => ({ icaoId: id, lat, lon, elev: 150, obsTime: 0, rawOb: '', wdir: 0, wspd: 0, wgst: null, visib: 10, altim: 1013, temp: 15, dewp: 5, wxString: null, clouds: [] });
// About 815 NM west to east along 32° N: too far on full tanks with a 60 min reserve.
const stations: Record<string, StationData> = { KDEP: { metar: metar('KDEP', 32, -98) }, KARR: { metar: metar('KARR', 32, -82) } };
const DAY = Date.parse('2026-10-23T14:00:00Z') / 1000; // 9 am in Texas
const args = (choice = choiceWith(tanks), departSec = DAY) => ({
  choice, from: 'KDEP', to: 'KARR', via: [], stations, variations: {}, windsState: null, departSec,
  minimums: DEFAULT_MINIMUMS, power: null, pickBy: 'time' as const,
});
const stop = (a: FuelAirport, insertAt = 0): StopPick => ({ id: a.id, name: a.name, pos: a.pos, insertAt, fa: a });

describe('a trip with a fuel stop', () => {
  it('non-stop it doesn’t make the reserve; with a stop halfway both flights do', () => {
    const direct = planTrip({ ...args(), stops: [] })!;
    expect(direct.flights).toHaveLength(1);
    expect(direct.plan.status).toBe('fail');

    const mid = fa('KMID', 32.05, -90);
    const trip = planTrip({ ...args(), stops: [stop(mid)], stations: { ...stations, KMID: asStation(mid) } })!;
    expect(trip.flights.map((f) => `${f.from}-${f.to}`)).toEqual(['KDEP-KMID', 'KMID-KARR']);
    expect(trip.plan.status).not.toBe('fail');
    const [one, two] = trip.flights;
    // Filled up at the stop, and left after 45 minutes on the ground.
    expect(two.refuel).toMatchObject({ at: 'KMID', toGal: full, capped: false, wbOk: true });
    expect(two.result.onBoardGal).toBeCloseTo(full);
    expect(two.result.departSec).toBe(one.result.arriveSec + 45 * 60);
    expect(two.rf.standardDay).toBe(true); // no weather report at the stop
    expect(trip.plan.totalMin).toBeCloseTo(one.result.timeMin + two.result.timeMin + 45);
  });

  it('fills up only as far as the W&B allows', () => {
    // Four people: full tanks would be over max takeoff weight.
    const heavy = Object.fromEntries(profile.stations.map((st, k) => [st.id, k < 2 ? 340 : 0]));
    const c = choiceWith(Object.fromEntries(profile.fuelTanks.map((t) => [t.id, t.usableGal * 0.6])), heavy);
    const fullW = computeWb(profile, { ...c.loading, fuelGal: tanks });
    expect(fullW.ok).toBe(false);
    const r = refuelFor(profile, c.loading, 'KMID', 10, 1.4, 20);
    expect(r.capped).toBe(true);
    expect(r.toGal).toBeLessThan(full);
    expect(r.toGal).toBeGreaterThan(10);
    const at = Object.fromEntries(profile.fuelTanks.map((t) => [t.id, (t.usableGal * r.toGal) / full]));
    expect(computeWb(profile, { ...c.loading, fuelGal: at, taxiGal: 1.4, tripGal: 20 }).ok).toBe(true);
  });

  it('suggests the stop that works, leaving out ones off the route, without your fuel, without a hard runway or too early', () => {
    const airports = [
      fa('KMID', 32.05, -90),
      fa('KJET', 32, -90.3, { fuel: ['A'] }),
      fa('KGRS', 31.95, -89.8, { runways: [{ id: '18/36', lengthFt: 3000, widthFt: 100, surface: 'TURF', lit: false, trueHdg: 180 }] }),
      fa('KFAR', 33.5, -90),
      fa('KEARLY', 32, -96.8), // flight 2 would be too long
      fa('KSHORT', 32, -90.5, { runways: [{ id: '18/36', lengthFt: 1200, widthFt: 60, surface: 'ASPH', lit: true, trueHdg: 180 }] }),
    ];
    const r = findStops(args(), airports, null);
    expect(r.stops).toBe(1);
    expect(r.near).toBe(3); // KMID, KEARLY, KSHORT
    expect(r.options.map((o) => o.stops[0].a.id)).toEqual(['KMID']);
  });

  it('after dark, only stops with a lit runway', () => {
    const dark = fa('KDARK', 32.05, -90, { runways: [{ id: '17/35', lengthFt: 5000, widthFt: 75, surface: 'ASPH', lit: false, trueHdg: 170 }] });
    const evening = Date.parse('2026-10-23T23:30:00Z') / 1000; // 6:30 pm in Texas: you'd land after dark
    expect(findStops(args(choiceWith(tanks), DAY), [dark], null).options).toHaveLength(1);
    expect(findStops(args(choiceWith(tanks), evening), [dark], null).options).toHaveLength(0);
  });
});
