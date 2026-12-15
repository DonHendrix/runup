import { describe, expect, it } from 'vitest';
import { fuelFor, isNight, pickBest, planChecks, planFlight, sunElevation, vfrAltitudeOk, vfrAltitudes, windTriangle, type PlanInput, type PlanLeg } from './flightPlan';
import { courseTrue, distanceNm } from './geo';
import { climbBetween, cruiseAt, type CruiseRow, type Performance } from './performance';
import type { RouteWinds } from './windsAloft';

// Made-up tables in the shape of a Cessna 172 POH. Not real POH numbers.
const climbRows: [number, number, number, number][] = [
  [0, 0, 0, 0], [1000, 1, 0.4, 2], [2000, 3, 0.8, 4], [3000, 5, 1.2, 6], [4000, 6, 1.5, 8], [5000, 8, 1.9, 10],
  [6000, 10, 2.2, 13], [7000, 12, 2.6, 16], [8000, 14, 3.0, 19], [9000, 17, 3.4, 22], [10000, 20, 3.9, 27],
];
const cruiseRows: CruiseRow[] = [2000, 4000, 6000, 8000, 10000].flatMap((alt, k) => [
  { altitude: alt, rpm: 2400, cells: [-20, 0, 20].map((d) => ({ pct: 70 - k * 4 - d / 10, ktas: 110 + k * 2, gph: 9 - k * 0.5 - d / 40 })) },
  { altitude: alt, rpm: 2500, cells: [-20, 0, 20].map(() => ({ pct: k === 0 ? null : 76 - k * 4, ktas: k === 0 ? null : 116 + k * 2, gph: k === 0 ? null : 10 - k * 0.5 })) },
]);
const perf: Performance = {
  tables: {},
  corrections: [],
  climbTfd: { tables: [{ weight: 2550, rows: climbRows.map(([altitude, timeMin, fuelGal, distNm]) => ({ altitude, timeMin, fuelGal, distNm })) }], startTaxiGal: 1.4, hotPctPer10C: 10 },
  cruise: { weight: 2550, isaDevs: [-20, 0, 20], rows: cruiseRows },
  cruiseRpm: 2400,
};

describe('climb table', () => {
  it('takes the top minus the field, as the POH says', () => {
    // Field 1,000 ft at standard (13 °C), to 5,000: (8 − 1) min, (1.9 − 0.4) gal, (10 − 2) NM
    const r = climbBetween(perf, 1000, 5000, 13, 2550);
    expect('outside' in r).toBe(false);
    if ('outside' in r) return;
    expect(r.timeMin).toBeCloseTo(7);
    expect(r.fuelGal).toBeCloseTo(1.5);
    expect(r.distNm).toBeCloseTo(8);
  });
  it('blends between rows and adds the hot-day increase', () => {
    // To 5,500: halfway 5,000–6,000 = 9 min, 2.05 gal, 11.5 NM; from SL field at 25 °C (10 °C above standard): +10%
    const r = climbBetween(perf, 0, 5500, 25, 2550);
    if ('outside' in r) throw new Error(r.outside);
    expect(r.timeMin).toBeCloseTo(9.9);
    expect(r.fuelGal).toBeCloseTo(2.255);
    expect(r.distNm).toBeCloseTo(12.65);
  });
  it('is outside above the table or the weight', () => {
    expect('outside' in climbBetween(perf, 0, 10500, 15, 2550)).toBe(true);
    expect('outside' in climbBetween(perf, 0, 5000, 15, 2600)).toBe(true);
  });
});

describe('cruise table', () => {
  it('reads at standard temperature on a row', () => {
    // 6,000 ft standard is 3 °C
    const r = cruiseAt(perf, 6000, 2400, 3);
    if ('outside' in r) throw new Error(r.outside);
    expect(r.ktas).toBeCloseTo(114);
    expect(r.gph).toBeCloseTo(8);
  });
  it('blends altitude and temperature', () => {
    // 7,000 ft (standard 1 °C) at 11 °C = +10: halfway 6,000–8,000, halfway std–+20
    const r = cruiseAt(perf, 7000, 2400, 11);
    if ('outside' in r) throw new Error(r.outside);
    expect(r.ktas).toBeCloseTo(115);
    // gph at 6,000: 8 (std), 7.5 (+20) → 7.75; at 8,000: 7.5, 7 → 7.25; halfway 7.5
    expect(r.gph).toBeCloseTo(7.5);
  });
  it('is outside where the POH gives no figure or above the table', () => {
    expect('outside' in cruiseAt(perf, 3000, 2500, 9)).toBe(true); // 2,000 ft 2500 RPM is dashes
    expect('outside' in cruiseAt(perf, 11000, 2400, -7)).toBe(true);
    expect('outside' in cruiseAt(perf, 6000, 2300, 3)).toBe(true);
    expect('outside' in cruiseAt(perf, 6000, 2400, 30)).toBe(true); // hotter than +20
  });
});

describe('wind triangle', () => {
  it('straight headwind and tailwind', () => {
    expect(windTriangle(90, 100, 90, 20).gs).toBeCloseTo(80);
    expect(windTriangle(90, 100, 270, 20).gs).toBeCloseTo(120);
  });
  it('a direct crosswind costs a little ground speed', () => {
    const t = windTriangle(0, 100, 90, 20);
    expect(t.wca).toBeCloseTo(11.54, 1);
    expect(t.gs).toBeCloseTo(97.98, 1);
  });
});

describe('VFR cruising altitudes', () => {
  it('east is odd + 500, west is even + 500', () => {
    expect(vfrAltitudes(19, 600, 12500)).toEqual([3500, 5500, 7500, 9500, 11500]);
    expect(vfrAltitudes(250, 600, 12500)).toEqual([2500, 4500, 6500, 8500, 10500, 12500]);
  });
  it('at least 1,000 ft above the higher airport', () => {
    expect(vfrAltitudes(90, 5400, 12500)).toEqual([7500, 9500, 11500]);
  });
});

describe('day or night', () => {
  it('knows noon from midnight in Austin', () => {
    const aus = { lat: 30.19, lon: -97.67 };
    expect(sunElevation(aus, Date.UTC(2026, 9, 22, 18, 30) / 1000)).toBeGreaterThan(45); // ~1:30 pm local
    expect(isNight(aus, Date.UTC(2026, 9, 23, 5, 0) / 1000)).toBe(true); // midnight local
    expect(isNight(aus, Date.UTC(2026, 9, 22, 18, 0) / 1000)).toBe(false);
  });
});

const winds = (dir: number, spd: number): RouteWinds => ({
  forecast: { basedOn: '', validAt: 0, useFrom: 0, useTo: 0 },
  levels: [3000, 6000, 9000, 12000].map((level) => ({ level, dir, spd, temp: 15 - (2 * level) / 1000 })),
  stations: [],
});
const input = (over: Partial<PlanInput> = {}): PlanInput => ({
  perf, from: { lat: 30.19, lon: -97.67 }, to: { lat: 32.85, lon: -96.85 }, distanceNm: 160, courseTrue: 15, variation: 4,
  depElevFt: 500, destElevFt: 500, depPa: 500, depTempC: 14, takeoffWeight: 2500, fuelOnBoardGal: 40, loadingTaxiGal: 1,
  winds: winds(195, 20), reserveMin: 60, maxAltitudeFt: 12500, departSec: Date.UTC(2026, 9, 22, 16, 0) / 1000, ...over,
});

describe('the fuel plan', () => {
  it('a tailwind: suggests a VFR altitude and leaves fuel for the reserve', () => {
    const p = planFlight(input(), null);
    expect(p.missing).toBeNull();
    // Course 015° true − 4° east variation = 011° magnetic: odd + 500, up to the 10,000 ft table top
    expect(p.options.map((o) => o.altitude)).toEqual([3500, 5500, 7500, 9500]);
    expect(p.best).not.toBeNull();
    const f = p.chosen!;
    expect(f.status).toBe('ok');
    // Taxi: the POH's 1.4 gal beats the loading's 1.0
    expect(f.taxi).toBeCloseTo(1.4);
    expect(f.landing).toBeCloseTo(40 - 1.4 - f.option.tripGal);
    // Every option's ground speed is TAS + 20 (straight tailwind)
    for (const o of p.options) expect(o.tri.gs).toBeCloseTo(o.tas + 20, 0);
  });

  it('picks the shortest time, ties to less fuel', () => {
    const p = planFlight(input(), null);
    const fastest = Math.min(...p.options.map((o) => o.timeMin));
    expect(p.best!.timeMin).toBeLessThanOrEqual(fastest + 2);
    expect(pickBest([])).toBeNull();
  });

  it('you can pick another altitude', () => {
    expect(planFlight(input(), 3500).chosen!.option.altitude).toBe(3500);
  });

  it('NO-GO under your reserve, CAUTION near it', () => {
    const p = planFlight(input({ fuelOnBoardGal: 16 }), 3500);
    expect(p.chosen!.status).toBe('fail');
    expect(planChecks(p, 'N1')!.findings[0].level).toBe('fail');
    const o = p.chosen!.option;
    const near = fuelFor(input({ fuelOnBoardGal: 1.4 + o.tripGal + (70 / 60) * o.gph }), o);
    expect(near.status).toBe('caution');
  });

  it('night: under 45 minutes is NO-GO even with a smaller personal reserve', () => {
    const night = Date.UTC(2026, 9, 23, 4, 0) / 1000;
    const p = planFlight(input({ reserveMin: 20, departSec: night }), 3500);
    const o = p.chosen!.option;
    const f = fuelFor(input({ reserveMin: 20, departSec: night, fuelOnBoardGal: 1.4 + o.tripGal + (40 / 60) * o.gph }), o);
    expect(f.night).toBe(true);
    expect(f.status).toBe('fail');
    expect(f.reason).toMatch(/legal 45 min night/);
  });

  it('respects your maximum altitude', () => {
    expect(planFlight(input({ maxAltitudeFt: 6000 }), null).options.map((o) => o.altitude)).toEqual([3500, 5500]);
  });

  it('short trips leave out high altitudes', () => {
    const p = planFlight(input({ distanceNm: 25 }), null);
    expect(p.options[0].altitude).toBe(3500);
    expect(p.options.every((o, i) => i === 0 || o.cruise.timeMin >= 5)).toBe(true);
    expect(p.skipped.some((s) => /cruise/.test(s.why))).toBe(true);
  });

  it('no winds: worked out with no wind, and a caution', () => {
    const p = planFlight(input({ winds: null }), null);
    expect(p.options[0].tri.gs).toBeCloseTo(p.options[0].tas, 0);
    expect(planChecks(p, 'N1')!.findings.some((f) => f.title === 'Winds aloft not available')).toBe(true);
  });

  it('says what’s missing without failing the briefing', () => {
    const p = planFlight(input({ perf: { ...perf, cruise: undefined } }), null);
    expect(p.missing).toMatch(/cruise/);
    expect(planChecks(p, 'N1')).toBeUndefined();
    expect(planFlight(input({ perf: { ...perf, cruiseRpm: null } }), null).missing).toMatch(/RPM/);
  });
});

describe('pasting climb and cruise tables', () => {
  it('climb: altitude first, time/fuel/distance last', async () => {
    const { parseClimbRows } = await import('./performance');
    const r = parseClimbRows('PRESS ALT  TEMP  SPEED  RATE  TIME FUEL DIST\nS.L. 15 74 730 0 0.0 0\n1000 13 73 695 1 0.4 2\n2000 11 73 655 3 0.8 4');
    expect(r.rows).toEqual([
      { altitude: 0, timeMin: 0, fuelGal: 0, distNm: 0 },
      { altitude: 1000, timeMin: 1, fuelGal: 0.4, distNm: 2 },
      { altitude: 2000, timeMin: 3, fuelGal: 0.8, distNm: 4 },
    ]);
    expect(r.skipped).toHaveLength(1);
  });
  it('cruise: RPM rows under an altitude, dashes as blanks', async () => {
    const { parseCruiseRows } = await import('./performance');
    const r = parseCruiseRows('2000 2550 83 117 11.1 77 118 10.5 72 117 9.9\n2500 78 115 10.6 73 115 10.0 68 115 9.4\n4000 2600 - - - - - - - - - 82 120 10.9 77 120 10.3\n2500 72 114 9.7 68 114 9.2 64 113 8.8', 3);
    expect(r.skipped).toEqual([]);
    expect(r.rows).toHaveLength(4);
    expect(r.rows[1]).toEqual({ altitude: 2000, rpm: 2500, cells: [{ pct: 78, ktas: 115, gph: 10.6 }, { pct: 73, ktas: 115, gph: 10 }, { pct: 68, ktas: 115, gph: 9.4 }] });
    expect(r.rows[2].cells[0]).toEqual({ pct: null, ktas: null, gph: null });
    expect(r.rows[2].altitude).toBe(4000);
  });
  it('cruise: a line that doesn’t fit is skipped, not guessed', async () => {
    const { parseCruiseRows } = await import('./performance');
    const r = parseCruiseRows('2000 2550 83 117 11.1 77 118 10.5 72 117 9.9\n4000 2600 - - - - - - 82 120 10.9 77 120 10.3', 3);
    expect(r.rows).toHaveLength(1);
    expect(r.skipped).toHaveLength(1);
  });
});

describe('constant-speed propeller (182): RPM and manifold pressure', () => {
  // Rows as printed in a 182T POH, one page per altitude (fewer rows here).
  const PAGES = `CRUISE PERFORMANCE
PRESSURE ALTITUDE 2000 FEET
RPM MP -9°C 11°C 31°C
2300 24 76 136 13.4 73 137 12.9 70 137 12.5
     23 72 133 12.6 69 133 12.2 67 134 11.8
     22 67 129 11.9 65 129 11.5 62 129 11.2
CRUISE PERFORMANCE
PRESSURE ALTITUDE 8000 FEET
2300 22 66 136 11.7 63 136 11.3 61 136 11.0
     21 61 131 11.0 59 131 10.7 57 130 10.4`;

  it('reads pages with an altitude heading and an MP column', async () => {
    const { parseCruiseRows } = await import('./performance');
    const r = parseCruiseRows(PAGES, 3, true);
    expect(r.rows).toHaveLength(5);
    expect(r.rows[0]).toMatchObject({ altitude: 2000, rpm: 2300, mp: 24 });
    expect(r.rows[1]).toMatchObject({ altitude: 2000, rpm: 2300, mp: 23, cells: [{ pct: 72, ktas: 133, gph: 12.6 }, { pct: 69, ktas: 133, gph: 12.2 }, { pct: 67, ktas: 134, gph: 11.8 }] });
    expect(r.rows[3]).toMatchObject({ altitude: 8000, rpm: 2300, mp: 22 });
  });

  it('uses your MP, and full throttle where the table can’t reach it', async () => {
    const { parseCruiseRows } = await import('./performance');
    const rows = parseCruiseRows(PAGES, 3, true).rows;
    const p: Performance = { tables: {}, corrections: [], cruise: { weight: 3100, isaDevs: [-20, 0, 20], rows }, cruiseRpm: 2300, cruiseMp: 23 };
    // 2,000 ft standard (11 °C): the 23 in row
    const a = cruiseAt(p, 2000, 2300, 11, 23);
    if ('outside' in a) throw new Error(a.outside);
    expect(a.gph).toBeCloseTo(12.2);
    // 8,000 ft standard (−1 °C): no 23 in row, so the highest below it (22 in, full throttle)
    const b = cruiseAt(p, 8000, 2300, -1, 23);
    if ('outside' in b) throw new Error(b.outside);
    expect(b.gph).toBeCloseTo(11.3);
    // 5,000: halfway between them
    const c = cruiseAt(p, 5000, 2300, 5, 23);
    if ('outside' in c) throw new Error(c.outside);
    expect(c.gph).toBeCloseTo(11.75);
    expect(c.steps.join(' ')).toMatch(/Full throttle/);
    // No MP picked: says so
    expect(planFlight(input({ perf: { ...perf, cruise: p.cruise, cruiseRpm: 2300, cruiseMp: null } }), null).missing).toMatch(/manifold pressure/);
  });
});

describe('comparing power settings on the briefing', () => {
  it('plans every RPM at its own best altitude, quickest first', async () => {
    const { comparePower } = await import('../components/RouteFuelCard');
    const i = input();
    const list = comparePower({ input: i, perf: i.perf } as unknown as Parameters<typeof comparePower>[0]);
    expect(list.map((o) => o.rpm)).toEqual([2500, 2400]);
    expect(list[0].plan.chosen!.option.timeMin).toBeLessThanOrEqual(list[1].plan.chosen!.option.timeMin);
    // The aircraft's own setting is untouched
    expect(i.perf.cruiseRpm).toBe(2400);
  });
});

describe('least fuel, and checking the AI pick', () => {
  it('least fuel picks the lowest burn; quickest stays as before', () => {
    const t = planFlight(input(), null);
    const f = planFlight(input({ pickBy: 'fuel' }), null);
    expect(t.best).toBe(t.quickest);
    expect(f.best!.altitude).toBe(f.leastFuel!.altitude);
    expect(f.leastFuel!.tripGal).toBe(Math.min(...f.options.map((o) => o.tripGal)));
  });

  it('uses Claude’s pick only if it is on the list, and never one that cuts into the reserve when another doesn’t', async () => {
    const { checkPick, everyOption, choicesFor } = await import('./altitudePick');
    const i = input();
    const list = everyOption(i);
    expect(new Set(list.map((o) => o.rpm))).toEqual(new Set([2400, 2500]));
    expect(choicesFor(i, list)!.options).toHaveLength(list.length);
    const some = list[list.length - 1];
    expect(checkPick(list, { id: some.id, reason: 'r' })).toMatchObject({ status: 'used', pick: { id: some.id } });
    expect(checkPick(list, { id: '99999/2400', reason: 'r' }).status).toBe('not-found');
    // Make the pick short of fuel: the app uses the quickest one that isn't.
    const short = list.map((o, k) => (k === 0 ? { ...o, fuel: { ...o.fuel, status: 'fail' as const } } : o));
    const r = checkPick(short, { id: short[0].id, reason: 'r' });
    expect(r.status).toBe('replaced');
    if (r.status === 'replaced') expect(r.pick.fuel.status).not.toBe('fail');
    // If every option is short, the pick stands (and the banner says NO-GO).
    const allShort = list.map((o) => ({ ...o, fuel: { ...o.fuel, status: 'fail' as const } }));
    expect(checkPick(allShort, { id: allShort[0].id, reason: 'r' }).status).toBe('used');
  });
});

describe('a route with waypoints', () => {
  const A = { lat: 30.19, lon: -97.67 }, W = { lat: 31.66, lon: -97.27 }, B = { lat: 32.85, lon: -96.85 };
  const leg = (from: string, to: string, a: typeof A, b: typeof A, over: Partial<PlanLeg> = {}): PlanLeg => ({
    from, to, a, b, distanceNm: distanceNm(a, b), courseTrue: courseTrue(a, b), variation: 4, winds: winds(195, 20), ...over,
  });
  const two = [leg('KAUS', 'ACT', A, W), leg('ACT', 'KDAL', W, B)];
  const total = two[0].distanceNm + two[1].distanceNm;

  it('one leg works out the same as before', () => {
    const direct = planFlight(input(), 5500).chosen!.option;
    const oneLeg = planFlight(input({ legs: [leg('KAUS', 'KDAL', input().from, input().to, { distanceNm: 160, courseTrue: 15 })] }), 5500).chosen!.option;
    expect(oneLeg.timeMin).toBeCloseTo(direct.timeMin, 6);
    expect(oneLeg.tripGal).toBeCloseTo(direct.tripGal, 6);
    expect(oneLeg.steps).toEqual(direct.steps);
    expect(direct.legs).toHaveLength(1);
  });

  it('adds up the legs, with the climb on the first', () => {
    const o = planFlight(input({ legs: two, distanceNm: total }), 5500).chosen!.option;
    expect(o.legs.map((l) => `${l.from}-${l.to}`)).toEqual(['KAUS-ACT', 'ACT-KDAL']);
    expect(o.legs[0].climb.distNm).toBeCloseTo(o.climb.distNm, 6);
    expect(o.legs[1].climb.distNm).toBe(0);
    expect(o.legs.reduce((t, l) => t + l.timeMin, 0)).toBeCloseTo(o.timeMin, 6);
    expect(o.legs.reduce((t, l) => t + l.fuelGal, 0)).toBeCloseTo(o.tripGal, 6);
    expect(o.cruise.distNm).toBeCloseTo(total - o.climb.distNm, 6);
    expect(o.steps.join('\n')).toMatch(/Leg 2: ACT → KDAL/);
  });

  it('a short first leg: the climb spills into the next', () => {
    const near = { lat: 30.25, lon: -97.65 };
    const legs = [leg('KAUS', 'X', A, near), leg('X', 'KDAL', near, B)];
    const o = planFlight(input({ legs, distanceNm: legs[0].distanceNm + legs[1].distanceNm }), 9500).chosen!.option;
    expect(o.legs[0].climb.distNm).toBeCloseTo(legs[0].distanceNm, 6);
    expect(o.legs[0].cruise.distNm).toBe(0);
    expect(o.legs[1].climb.distNm).toBeGreaterThan(0);
  });

  it('each leg gets its own wind and heading', () => {
    const legs = [leg('KAUS', 'ACT', A, W, { winds: winds(270, 30) }), leg('ACT', 'KDAL', W, B, { winds: winds(90, 30) })];
    const [l1, l2] = planFlight(input({ legs, distanceNm: total }), 5500).chosen!.option.legs;
    expect(l1.wind!.dir).toBe(270);
    expect(l2.wind!.dir).toBe(90);
    // Wind from the west: crab left of course; from the east: crab right.
    const turn = (l: typeof l1) => ((l.headingMag - l.courseMag + 540) % 360) - 180;
    expect(turn(l1)).toBeLessThan(-5);
    expect(turn(l2)).toBeGreaterThan(5);
  });

  it('a leg flown the other way: CAUTION when the altitude is wrong for it', () => {
    // North, then a long leg back south-west: most of the distance is west-bound.
    const far = { lat: 30.5, lon: -99.5 };
    const legs = [leg('KAUS', 'ACT', A, W), leg('ACT', 'KJCT', W, far)];
    const p = planFlight(input({ legs, distanceNm: legs[0].distanceNm + legs[1].distanceNm }), null);
    expect(p.eastbound).toBe(false);
    expect(p.options.every((o) => Math.floor(o.altitude / 1000) % 2 === 0)).toBe(true); // even + 500
    const o = p.options.find((x) => x.altitude === 6500)!;
    expect(o.legs[0].vfrOk).toBe(false); // north-east-bound at 6,500
    expect(o.legs[1].vfrOk).toBe(true);
    const checks = planChecks(planFlight(input({ legs, distanceNm: legs[0].distanceNm + legs[1].distanceNm }), 6500), 'N1');
    expect(checks!.findings.some((f) => f.level === 'caution' && /Leg KAUS → ACT is east-bound: 6,500 ft is a west-bound VFR altitude/.test(f.title))).toBe(true);
    // Under 3,000 ft above the ground the rule doesn't apply.
    expect(vfrAltitudeOk(2500, 10, 500)).toBe(true);
    expect(vfrAltitudeOk(6500, 10, 500)).toBe(false);
  });
});
