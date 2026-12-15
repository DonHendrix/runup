import { describe, expect, it } from 'vitest';
import {
  checkRunways, computeDistances, grade, isGrass, lookupTable, parsePastedRows, runwayLengthFt, windForPerformance,
  type Correction, type Performance, type PerfGrid,
} from './performance';

// The sample 2,550 lb "takeoff over 50 ft" table from the Runup design.
const to50: PerfGrid = {
  weight: 2550,
  altitudes: [0, 1000, 2000, 3000, 4000],
  temps: [0, 10, 20, 30, 40],
  values: [
    [1465, 1575, 1690, 1810, 1945],
    [1605, 1730, 1860, 1995, 2140],
    [1765, 1905, 2050, 2205, 2370],
    [1950, 2105, 2270, 2445, 2630],
    [2165, 2345, 2530, 2730, 2945],
  ],
};
// A made-up ground roll table: exactly half the 50 ft values.
const toRoll: PerfGrid = { ...to50, values: to50.values.map((r) => r.map((v) => v! / 2)) };

const rule = (r: Partial<Correction>): Correction => ({ id: Math.random().toString(), kind: 'custom', appliesTo: 'both', percent: 0, perKt: 0, maxKt: null, name: '', when: 'always', ...r });
const perf: Performance = {
  tables: { to50: { grids: [to50] }, toRoll: { grids: [toRoll] } },
  corrections: [
    rule({ kind: 'headwind', percent: 10, perKt: 9 }),
    rule({ kind: 'tailwind', percent: 10, perKt: 2, maxKt: 10 }),
    rule({ kind: 'grass', appliesTo: 'takeoff', percent: 15 }),
  ],
};
const cond = { pressureAltitude: 2380, tempC: 24, weight: 2550, headwind: 0, grass: false, askOn: [] };

describe('reading a POH table', () => {
  it('matches a hand-worked interpolation', () => {
    // Altitude: 2,380 is 38% of the way from 2,000 to 3,000.
    //   20 °C: 2,050 + 0.38 × (2,270 − 2,050) = 2,133.6
    //   30 °C: 2,205 + 0.38 × (2,445 − 2,205) = 2,296.2
    // Temperature: 24 is 40% of the way from 20 to 30.
    //   2,133.6 + 0.4 × (2,296.2 − 2,133.6) = 2,198.64
    const r = lookupTable({ grids: [to50] }, 2380, 24, 2550);
    expect(r.value).toBeCloseTo(2198.64, 2);
    expect(r.steps.join('\n')).toContain('2,133.6');
  });

  it('gives exact table values on a row and column', () => {
    expect(lookupTable({ grids: [to50] }, 3000, 10, 2550).value).toBe(2105);
  });

  it('never extrapolates above the table', () => {
    const hot = lookupTable({ grids: [to50] }, 2000, 45, 2550);
    expect(hot.value).toBeNull();
    expect(hot.outside).toMatch(/above the table’s highest, 40 °C/);
    expect(lookupTable({ grids: [to50] }, 4500, 20, 2550).value).toBeNull();
    expect(lookupTable({ grids: [to50] }, 2000, 20, 2600).outside).toMatch(/above the table’s 2,550 lb/);
  });

  it('uses the table edge below it, and says so', () => {
    const cold = lookupTable({ grids: [to50] }, 0, -10, 2200);
    expect(cold.value).toBe(1465);
    expect(cold.edges.join(' ')).toMatch(/Temperature -10 °C is below/);
    expect(cold.edges.join(' ')).toMatch(/Weight 2,200 lb is below/);
    expect(lookupTable({ grids: [to50] }, -300, 0, 2550).value).toBe(1465);
  });

  it('interpolates between weights', () => {
    const light: PerfGrid = { ...to50, weight: 2200, values: to50.values.map((r) => r.map((v) => v! - 400)) };
    const r = lookupTable({ grids: [to50, light] }, 1000, 10, 2375); // halfway
    expect(r.value).toBeCloseTo(1730 - 200, 6);
  });

  it('reports a blank cell instead of guessing', () => {
    const holey: PerfGrid = { ...to50, values: to50.values.map((r, i) => r.map((v, j) => (i === 2 && j === 2 ? null : v))) };
    expect(lookupTable({ grids: [holey] }, 2380, 24, 2550).outside).toMatch(/no figure at 2,000 ft, 20 °C/);
  });
});

describe('corrections and margin', () => {
  it('applies headwind then margin', () => {
    const r = computeDistances(perf, 'takeoff', { ...cond, headwind: 9 }, 50);
    expect(r.total).toBeCloseTo(2198.64 * 0.9, 2);
    expect(r.totalReq).toBeCloseTo(2198.64 * 0.9 * 1.5, 2);
    expect(r.rollReq).toBeCloseTo(1099.32 * 0.9 * 1.5, 2);
  });

  it('adds grass as a percent of ground roll to both distances', () => {
    const r = computeDistances(perf, 'takeoff', { ...cond, grass: true }, 0);
    expect(r.roll).toBeCloseTo(1099.32 * 1.15, 2);
    expect(r.total).toBeCloseTo(2198.64 + 1099.32 * 0.15, 2);
  });

  it('flags a tailwind over the POH maximum', () => {
    const r = computeDistances(perf, 'takeoff', { ...cond, headwind: -12 }, 0);
    expect(r.total).toBeCloseTo(2198.64 * 1.6, 2);
    expect(r.tailwindOverMax).toMatch(/12 kt is over the POH’s 10 kt/);
  });

  it('says when there is no landing table', () => {
    expect(computeDistances(perf, 'landing', cond, 50).outside).toMatch(/No landing table/);
  });
});

describe('runway check', () => {
  it('grades NO-GO on ground roll, CAUTION on 50 ft', () => {
    const r = computeDistances(perf, 'takeoff', cond, 50); // roll 1,649, 50 ft 3,298
    expect(grade(r, 1500).status).toBe('fail');
    expect(grade(r, 3000).status).toBe('caution');
    expect(grade(r, 3400).status).toBe('ok');
    expect(grade(r, null).status).toBe('caution');
  });

  it('checks each runway end with its own wind', () => {
    const rows = checkRunways(perf, {
      phase: 'takeoff',
      runways: [{ id: '02/20', dimension: '7002x150', surface: 'C', alignment: 20 }, { id: 'H1', dimension: '50x50' }],
      wind: { wdir: 200, wspd: 9, wgst: null, variation: 0 },
      pressureAltitude: 2380, tempC: 24, weight: 2550, lengthOverrides: {}, grassOverride: null, askOn: [],
    }, 50);
    expect(rows.map((r) => r.runway)).toEqual(['20', '02']);
    expect(rows[0].headwind).toBeCloseTo(9, 6);
    expect(rows[1].headwind).toBeCloseTo(-9, 6);
    expect(rows[0].status).toBe('ok');
  });
});

describe('wind for performance', () => {
  const end = { name: '20', heading: 200 };
  it('takes no gust credit on a headwind', () => {
    expect(windForPerformance({ wdir: 200, wspd: 10, wgst: 20, variation: 0 }, end).headwind).toBeCloseTo(10, 6);
  });
  it('uses the gust on a tailwind', () => {
    expect(windForPerformance({ wdir: 20, wspd: 5, wgst: 12, variation: 0 }, end).headwind).toBeCloseTo(-12, 6);
  });
  it('counts variable wind as a tailwind', () => {
    expect(windForPerformance({ wdir: 'VRB', wspd: 4, wgst: null, variation: 0 }, end).headwind).toBe(-4);
  });
});

describe('pasting', () => {
  it('splits Cessna-style alternating ground roll / 50 ft columns', () => {
    const text = [
      'TAKEOFF DISTANCE MAXIMUM WEIGHT 2550 LBS',
      'PRESS ALT FT  0°C GRND ROLL  TOTAL',
      'S.L.\t860\t1465\t925\t1575',
      '1000\t940\t1605\t1,010\t1,730',
    ].join('\n');
    const p = parsePastedRows(text, 2);
    expect(p.altitudes).toEqual([0, 1000]);
    expect(p.grids[0]).toEqual([[860, 925], [940, 1010]]);
    expect(p.grids[1]).toEqual([[1465, 1575], [1605, 1730]]);
    expect(p.skipped.length).toBe(2);
  });
  it('reads a plain grid', () => {
    const p = parsePastedRows('0 1465 1575\n1000 1605 1730', 2);
    expect(p.grids).toEqual([[[1465, 1575], [1605, 1730]]]);
  });
});

describe('airport data', () => {
  it('reads runway length and surface', () => {
    expect(runwayLengthFt('7002x150')).toBe(7002);
    expect(runwayLengthFt(undefined)).toBeNull();
    expect(isGrass('T')).toBe(true);
    expect(isGrass('C')).toBe(false);
  });
});
