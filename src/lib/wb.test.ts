import { describe, expect, it } from 'vitest';
import backup from '../test/fixtures/sample-fleet.json';
import type { AircraftProfile, Loading } from './aircraft';
import { computeWb } from './wb';

const aircraft = backup.aircraft as unknown as AircraftProfile[];
const loadings = backup.loadings as unknown as Loading[];
const plane = (tail: string) => aircraft.find((a) => a.tailNumber === tail)!;
const sheetLoading = (tail: string) => loadings.find((l) => l.aircraftId === plane(tail).id)!;

describe('matches your W&B spreadsheet', () => {
  // The spreadsheet's total row is after "Fuel Start, Taxi, Runup" (−7 lb), which is our TAKEOFF line.
  it('N101RU: 2,545.28 lb, moment 114,211.14, CG 44.87', () => {
    const r = computeWb(plane('N101RU'), sheetLoading('N101RU'));
    expect(r.takeoff.weight).toBeCloseTo(2545.28, 1);
    expect(r.takeoff.moment).toBeCloseTo(114211.14, 0);
    expect(r.takeoff.cg).toBeCloseTo(44.87, 2);
    expect(r.ok).toBe(true);
  });

  it('N108RU: 2,549.4 lb, moment 113,400.56, CG 44.48', () => {
    const r = computeWb(plane('N108RU'), sheetLoading('N108RU'));
    expect(r.takeoff.weight).toBeCloseTo(2549.4, 1);
    expect(r.takeoff.moment).toBeCloseTo(113400.56, 0);
    expect(r.takeoff.cg).toBeCloseTo(44.48, 2);
    // The sheet loads 52 gal into tanks it labels "usable 40 gal", so the app flags it.
    expect(r.problems.map((p) => p.text).join(' ')).toContain('12.0 gal over its 40.0 gal usable capacity');
  });
});

describe('a loading worked by hand', () => {
  // Made-up aircraft so every number is easy to follow with a calculator.
  const p: AircraftProfile = {
    ...plane('N101RU'),
    emptyWeight: 1600, emptyMoment: 64000, // arm 40.0
    stations: [
      { id: 'front', name: 'Front seats', arm: 37, maxWeight: null },
      { id: 'bag', name: 'Baggage', arm: 95, maxWeight: 120 },
    ],
    fuelTanks: [{ id: 'main', name: 'Main tanks', usableGal: 50, arm: 48, fuelType: 'avgas' }],
    combinedLimits: [],
  };
  const l: Loading = {
    id: 'x', aircraftId: p.id, name: 'Hand check', updatedAt: '',
    stationWeights: { front: 340, bag: 60 }, fuelGal: { main: 40 }, taxiGal: 1, tripGal: 10,
  };
  //   Empty      1,600 lb × 40 = 64,000
  //   Front        340 lb × 37 = 12,580
  //   Baggage       60 lb × 95 =  5,700
  //   Fuel 40 gal  240 lb × 48 = 11,520
  //   RAMP       2,240 lb        93,800   CG = 93,800 ÷ 2,240 = 41.875
  //   Taxi 1 gal    −6 lb × 48 =   −288
  //   TAKEOFF    2,234 lb        93,512   CG = 41.859
  //   Trip 10 gal  −60 lb × 48 = −2,880
  //   LANDING    2,174 lb        90,632   CG = 41.689
  const r = computeWb(p, l);
  it('ramp', () => {
    expect(r.ramp.weight).toBe(2240);
    expect(r.ramp.moment).toBe(93800);
    expect(r.ramp.cg).toBeCloseTo(41.875, 3);
  });
  it('takeoff', () => {
    expect(r.takeoff.weight).toBe(2234);
    expect(r.takeoff.moment).toBe(93512);
    expect(r.takeoff.cg).toBeCloseTo(41.859, 3);
  });
  it('landing', () => {
    expect(r.landing.weight).toBe(2174);
    expect(r.landing.moment).toBe(90632);
    expect(r.landing.cg).toBeCloseTo(41.689, 3);
    expect(r.fuelAtLandingGal).toBe(29);
  });
});

describe('flags limits with the amount', () => {
  const p = plane('N101RU');
  const base = sheetLoading('N101RU');
  const texts = (l: Loading) => computeWb(p, l).problems.map((x) => x.text);

  it('over max takeoff weight', () => {
    const t = texts({ ...base, stationWeights: { ...base.stationWeights, pax4: 100 } });
    expect(t.some((x) => /^Takeoff 2,645 lb is 95 lb over the 2,550 lb max takeoff weight/.test(x))).toBe(true);
  });
  it('planned burn more than on board is marked, so the briefing can leave it to Route & fuel', () => {
    const r = computeWb(p, { ...base, fuelGal: { main: 20 }, tripGal: 40 });
    const short = r.problems.filter((x) => x.fuelShort);
    expect(short).toHaveLength(1);
    expect(short[0].text).toMatch(/^Planned burn .* more than the 20\.0 gal on board\.$/);
  });
  it('baggage over its own limit and the combined limit', () => {
    const t = texts({ ...base, stationWeights: { ...base.stationWeights, pax3: 0, bag1: 100, bag2: 60 } });
    expect(t).toContain('Baggage 2 60 lb is 10 lb over its 50 lb limit.');
    expect(t).toContain('Baggage 1 + 2: 160 lb is 40 lb over the 120 lb combined limit.');
  });
  it('CG aft of the limit, and by how much', () => {
    // Light pilot up front, heavy rear seat: CG moves aft.
    const t = texts({ ...base, stationWeights: { pilot: 150, copilot: 0, pax3: 200, pax4: 200, bag1: 0, bag2: 0 }, fuelGal: { main: 10 } });
    expect(t.some((x) => /^Takeoff CG 4\d\.\d\d in is \d\.\d\d in aft of the 47\.30 in normal category limit/.test(x))).toBe(true);
  });
  it('182 max landing weight', () => {
    const c = plane('N103RU');
    const l: Loading = { id: 'y', aircraftId: c.id, name: '', updatedAt: '', stationWeights: { pilot: 200, copilot: 200, pax3: 200, pax4: 150 }, fuelGal: { main: 40 }, taxiGal: 1.7, tripGal: 5 };
    const r = computeWb(c, l);
    expect(r.problems.some((x) => x.text.includes('over the 2,950 lb max landing weight'))).toBe(true);
  });
});
