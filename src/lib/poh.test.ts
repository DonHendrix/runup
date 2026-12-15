// Checks the C172S POH data files: the POH sample loading problem, and that
// a POH update file never touches the airplane's empty weight.
import { beforeEach, describe, expect, it } from 'vitest';
import backup from '../test/fixtures/sample-fleet.json';
import update from '../test/fixtures/sample-poh-changes.json';
import sample from '../../poh-sample-172S.json';
import type { AircraftProfile, Loading } from './aircraft';
import { checkEnvelope } from './envelope';
import { lookupTable } from './performance';
import { vaAt } from './va';
import { computeWb } from './wb';
import { useTestBackend } from '../test/backend';

const mem = await useTestBackend();
const store = await import('./aircraftStore');

describe('POH sample loading problem (POH 6-10, Figure 6-3)', () => {
  const p = sample.aircraft[0] as unknown as AircraftProfile;
  const l = sample.loadings[0] as Loading;
  const r = computeWb(p, l);

  it('ramp 2558 lb, moment 113.2', () => {
    expect(r.ramp.weight).toBeCloseTo(2558, 6);
    expect(r.ramp.moment / 1000).toBeCloseTo(113.2, 1);
  });

  it('takeoff 2550 lb, moment 112.8, CG about 44.2 in, inside the envelope', () => {
    expect(r.takeoff.weight).toBeCloseTo(2550, 6);
    expect(r.takeoff.moment / 1000).toBeCloseTo(112.8, 1);
    expect(r.takeoff.cg).toBeCloseTo(44.2, 1); // 112.8 ÷ 2550 = 44.24; unrounded 44.25
    expect(r.takeoffEnvelope.inside).toBe(true);
    expect(r.ok).toBe(true);
  });

  it('is not utility category (rear seats and baggage are loaded)', () => {
    expect(r.utility?.eligible).toBe(false);
    expect(r.utility?.reasons.join(' ')).toMatch(/Rear seats must be empty/);
  });
});

describe('C172S limits from Section 2', () => {
  const p = sample.aircraft[0] as unknown as AircraftProfile;
  it('normal forward limit is a straight line from 35.0 at 1950 to 41.0 at 2550', () => {
    const at2250 = checkEnvelope(2250, 37.9, p.envelopeNormal);
    expect(at2250.inside).toBe(false); // limit there is 38.0
    expect(checkEnvelope(2250, 38.0, p.envelopeNormal).inside).toBe(true);
    expect(checkEnvelope(2000, 47.4, p.envelopeNormal).inside).toBe(false);
  });
  it('utility: 2200 lb at 40.6 is aft of the 40.5 limit', () => {
    expect(checkEnvelope(2200, 40.6, p.envelopeUtility!).inside).toBe(false);
  });
  it('Va: table, interpolation, and labeled estimate below 1900 lb', () => {
    expect(vaAt(2550, p).va).toBe(105);
    expect(vaAt(2375, p).va).toBeCloseTo(101.5, 6);
    const light = vaAt(1700, p);
    expect(light.va).toBeCloseTo(90 * Math.sqrt(1700 / 1900), 6);
    expect(light.estimate).toBe(true);
  });
  it('takeoff tables: 2550 lb, sea level, 0 °C is 860 / 1465 (POH 5-15)', () => {
    expect(lookupTable(p.performance.tables.toRoll!, 0, 0, 2550).value).toBe(860);
    expect(lookupTable(p.performance.tables.to50!, 0, 0, 2550).value).toBe(1465);
    expect(lookupTable(p.performance.tables.to50!, 8000, 40, 2200).value).toBe(2950); // POH 5-17
    expect(lookupTable(p.performance.tables.to50!, 8500, 20, 2550).value).toBeNull(); // never past 8,000 ft
    expect(lookupTable(p.performance.tables.ldg50!, 8000, 40, 2000).value).toBe(1755); // POH 5-24, any weight
  });
});

describe('N101RU update file', () => {
  beforeEach(() => mem.clear());

  it('adds POH data but keeps the real empty weight, moment and loading totals', async () => {
    await store.importAll(JSON.stringify(backup), 'replace');
    const before = (await store.listAircraft()).find((a) => a.tailNumber === 'N101RU')!;
    const loadBefore = (await store.listLoadings(before.id))[0];
    const wbBefore = computeWb(before, loadBefore);

    // Even a file that tries to change the empty weight can't.
    const sneaky = structuredClone(update) as typeof update & { updates: { set: Record<string, unknown> }[] };
    sneaky.updates[0].set.emptyWeight = 1;
    sneaky.updates[0].set.emptyMoment = 1;
    const preview = await store.applyUpdate(JSON.stringify(sneaky));
    expect(preview[0].ignored).toEqual(['emptyWeight', 'emptyMoment']);

    const after = (await store.listAircraft()).find((a) => a.tailNumber === 'N101RU')!;
    expect(after.emptyWeight).toBe(before.emptyWeight);
    expect(after.emptyMoment).toBe(before.emptyMoment);
    expect(after.id).toBe(before.id);
    expect(after.maxRampWeight).toBe(2558);
    expect(after.stations.map((s) => s.name)).toEqual(['Front seats', 'Rear seats', 'Baggage A', 'Baggage B']);

    const loadAfter = (await store.listLoadings(after.id))[0];
    expect(loadAfter.stationWeights).toEqual({ front: 455, rear: 175, bagA: 0, bagB: 24 });
    const wbAfter = computeWb(after, loadAfter);
    expect(wbAfter.takeoff.weight).toBeCloseTo(wbBefore.takeoff.weight, 6);
    expect(wbAfter.takeoff.moment).toBeCloseTo(wbBefore.takeoff.moment, 6);
  });

  it('refuses when the aircraft is not in the app', async () => {
    await expect(store.applyUpdate(JSON.stringify(update))).rejects.toThrow(/N101RU isn’t in the app yet/);
  });

  it('the sample test profile imports alongside, without touching N101RU', async () => {
    await store.importAll(JSON.stringify(backup), 'replace');
    await store.importAll(JSON.stringify(sample), 'merge');
    const list = await store.listAircraft();
    expect(list).toHaveLength(9);
    expect(list.find((a) => a.tailNumber === 'N101RU')!.emptyWeight).toBeCloseTo(1736.28, 6);
  });
});
