import { describe, expect, it } from 'vitest';
import { blankProfile } from './aircraft';
import { cgRangeAt, checkEnvelope } from './envelope';
import { vaAt } from './va';

// The Cessna 172 envelope from the spreadsheets.
const env172 = [
  { weight: 1500, cg: 35 }, { weight: 1950, cg: 35 }, { weight: 2550, cg: 41 },
  { weight: 2550, cg: 47.3 }, { weight: 1500, cg: 47.3 },
];

describe('envelope', () => {
  it('finds the CG limits at a weight', () => {
    expect(cgRangeAt(1800, env172)).toEqual({ forward: 35, aft: 47.3 });
    // Halfway up the slanted forward edge: 2,250 lb → 38.0 in.
    expect(cgRangeAt(2250, env172)!.forward).toBeCloseTo(38, 6);
  });
  it('says inside / forward / aft / above, with amounts', () => {
    expect(checkEnvelope(2250, 40, env172).inside).toBe(true);
    const fwd = checkEnvelope(2250, 37.5, env172);
    expect(fwd.inside === false && fwd.problem === 'forward' && fwd.by).toBeCloseTo(0.5, 6);
    const aft = checkEnvelope(2000, 47.9, env172);
    expect(aft.inside === false && aft.problem === 'aft' && aft.by).toBeCloseTo(0.6, 6);
    const above = checkEnvelope(2600, 44, env172);
    expect(above.inside === false && above.problem === 'above' && above.by).toBe(50);
  });
  it('counts points exactly on the edge as inside', () => {
    expect(checkEnvelope(2550, 47.3, env172).inside).toBe(true);
    expect(checkEnvelope(1950, 35, env172).inside).toBe(true);
  });
});

describe('maneuvering speed', () => {
  const p = { ...blankProfile(), maxTakeoffWeight: 2550, vaMax: 105 };
  it('scales with √(weight ÷ max weight)', () => {
    // 105 × √(2,000 ÷ 2,550) = 105 × 0.8856 = 93.0
    expect(vaAt(2000, p).va).toBeCloseTo(93.0, 1);
    expect(vaAt(2550, p).va).toBe(105);
  });
  it('interpolates a POH table', () => {
    const t = { ...p, vaTable: [{ weight: 2550, va: 105 }, { weight: 2200, va: 98 }, { weight: 1900, va: 90 }] };
    // Halfway between 1,900 (90) and 2,200 (98) → 94
    expect(vaAt(2050, t).va).toBeCloseTo(94, 6);
    expect(vaAt(2550, t).va).toBe(105);
  });
  it('says when it can’t give a number', () => {
    expect(vaAt(2600, p).va).toBeNull();
    expect(vaAt(2000, blankProfile()).va).toBeNull();
  });
});

describe('Va from the speed list', () => {
  const p182 = { ...blankProfile(), maxTakeoffWeight: 3100 };
  it('uses VA entries with weights as a table', () => {
    const p = { ...p182, speeds: [
      { name: 'VA', kias: 110, note: '3100 lb' }, { name: 'VA', kias: 101, note: '2600 lb' }, { name: 'VA', kias: 91, note: '2,100 lb' },
      { name: 'VNE', kias: 175, note: 'Never exceed' },
    ] };
    const r = vaAt(2850, p);
    expect(r.va).toBeCloseTo(105.5, 1);
    expect(r.method).toContain('speed list');
  });
  it('uses a single VA at max takeoff weight', () => {
    const r = vaAt(3100, { ...p182, speeds: [{ name: 'Maneuvering speed', kias: 110, note: '' }] });
    expect(r.va).toBe(110);
  });
  it('prefers the profile’s own Va', () => {
    const r = vaAt(3100, { ...p182, vaMax: 105, speeds: [{ name: 'VA', kias: 110, note: '' }] });
    expect(r.va).toBe(105);
  });
});
